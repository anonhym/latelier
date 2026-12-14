import { isWriteStage } from '../mongo/writeStages.ts';
import { AgentToolError } from './errorMap.ts';
import { echoKey, UNPRINTABLE } from './safeText.ts';

/** X27 §7.2: the only stages an Agent may run, at any depth. A stage a later server adds stays refused until it is listed here. */
export const ALLOWED_STAGES: ReadonlySet<string> = new Set([
  '$match',
  '$project',
  '$addFields',
  '$set',
  '$unset',
  '$group',
  '$sort',
  '$limit',
  '$skip',
  '$unwind',
  '$count',
  '$sortByCount',
  '$bucket',
  '$bucketAuto',
  '$facet',
  '$replaceRoot',
  '$replaceWith',
  '$lookup',
  '$graphLookup',
  '$unionWith',
  '$sample',
  '$redact',
  '$densify',
  '$fill',
  '$setWindowFields',
  '$geoNear',
]);

/** X27 §7.3: operators that run JavaScript per document. */
export const SERVER_JS_KEYS: ReadonlySet<string> = new Set(['$where', '$function', '$accumulator']);

/** How many pipelines may sit inside one another (`$facet`, `$lookup.pipeline`, `$unionWith.pipeline`). */
export const MAX_PIPELINE_NESTING = 16;
/** How deep any JSON value an Agent sends may nest, so no walk below can exhaust the stack. */
export const MAX_JSON_DEPTH = 100;

/**
 * What an Agent can use in place of a stage that is refused (X27 §17.2).
 * Keyed by the stage, held as an own-property record so no inherited name matches.
 */
export const STAGE_ALTERNATIVES: Readonly<Record<string, string>> = Object.freeze({
  $collStats: 'Use count for a document count, collection_stats for sizes and indexes, or collection_schema for the shape.',
  $indexStats: 'list_indexes lists the indexes.',
  $out: 'Agents are read-only.',
  $merge: 'Agents are read-only.',
  $search: 'Atlas Search is not available to Agents.',
  $searchMeta: 'Atlas Search is not available to Agents.',
  $vectorSearch: 'Atlas Search is not available to Agents.',
});

function invalid(message: string): AgentToolError {
  return new AgentToolError('INVALID_INPUT', message);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Refuses a value nested deeper than `MAX_JSON_DEPTH`. Iterative, and run before
 * anything that recurses, because a 1 MiB message of `[[[[…` is valid JSON.
 */
export function assertDepth(value: unknown, max = MAX_JSON_DEPTH): void {
  const stack: Array<{ node: unknown; depth: number }> = [{ node: value, depth: 1 }];
  while (stack.length > 0) {
    const { node, depth } = stack.pop()!;
    if (typeof node !== 'object' || node === null) continue;
    if (depth > max) throw invalid('The input is nested too deeply.');
    for (const child of Array.isArray(node) ? node : Object.values(node)) {
      stack.push({ node: child, depth: depth + 1 });
    }
  }
}

/**
 * Refuses `$where`, `$function` and `$accumulator` anywhere in `value`: a find
 * filter, projection or sort, or any stage of a pipeline at any depth. A walk
 * over own keys, not a regex, so nothing here can backtrack.
 */
export function assertNoServerJs(value: unknown): void {
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const node = stack.pop();
    if (typeof node !== 'object' || node === null) continue;
    // Own keys; an array's are its indices. A loop, not `push(...node)`, which a long array would break.
    for (const key of Object.keys(node)) {
      if (SERVER_JS_KEYS.has(key)) {
        throw new AgentToolError('JS_NOT_ALLOWED', `${key} runs JavaScript on the server and is not allowed. Use $expr instead.`);
      }
      stack.push((node as Record<string, unknown>)[key]);
    }
  }
}

/** Called for every stage with its operator, its body and where it sits (`pipeline[2]`, `pipeline[1].$lookup.pipeline[0]`). */
export type StageVisitor = (op: string, body: unknown, path: string) => void;

/** The pipelines nested in one stage's body, each with the path that names it. A malformed container is refused rather than skipped. */
function nestedPipelines(op: string, body: unknown, path: string): Array<[path: string, pipeline: unknown]> {
  if (op === '$facet') {
    if (!isRecord(body)) throw invalid(`${path}: $facet takes an object of pipelines.`);
    return Object.keys(body).map((key): [string, unknown] => [`${path}.$facet.${echoKey(key)}`, body[key]]);
  }
  if ((op === '$lookup' || op === '$unionWith') && isRecord(body) && Object.hasOwn(body, 'pipeline')) {
    return [[`${path}.${op}.pipeline`, body.pipeline]];
  }
  return [];
}

/**
 * Calls `visit` for every stage of `pipeline` and of every pipeline nested in
 * it, outermost first. A stage that is not an object with exactly one operator
 * key is INVALID_INPUT, and says where: the server would refuse it anyway, and
 * a stage this walk cannot read is one it cannot vouch for. `path` names
 * `pipeline` itself; a `$facet` key in it is the Agent's own text.
 */
export function walkStages(pipeline: unknown, visit: StageVisitor, level = 0, path = 'pipeline'): void {
  if (level > MAX_PIPELINE_NESTING) throw invalid(`${path}: The pipeline is nested too deeply.`);
  if (!Array.isArray(pipeline)) throw invalid(`${path}: A pipeline must be an array of stages.`);
  pipeline.forEach((stage: unknown, index) => {
    const at = `${path}[${index}]`;
    if (!isRecord(stage)) throw invalid(`${at}: Each pipeline stage must be an object.`);
    const keys = Object.keys(stage);
    if (keys.length !== 1) throw invalid(`${at}: Each pipeline stage must have exactly one operator.`);
    const op = keys[0]!;
    const body = stage[op];
    visit(op, body, at);
    for (const [innerPath, inner] of nestedPipelines(op, body, at)) walkStages(inner, visit, level + 1, innerPath);
  });
}

/**
 * The stage allowlist (X27 §7.2) over the whole pipeline, nested pipelines
 * included. `isWriteStage` stays as a second line: a stage in `allowed` that
 * writes is still refused. `allowed` is a parameter so a test can prove that.
 */
export function assertPipeline(pipeline: unknown, allowed: ReadonlySet<string> = ALLOWED_STAGES): void {
  walkStages(pipeline, (op) => {
    if (allowed.has(op) && !isWriteStage(op)) return;
    // The operator is the Agent's own key: cut, and hidden when it holds an unsafe character.
    const shown = echoKey(op);
    const cut = op.length > shown.length && shown !== UNPRINTABLE ? '...' : '';
    const alternative = Object.hasOwn(STAGE_ALTERNATIVES, op) ? ` ${STAGE_ALTERNATIVES[op]}` : '';
    throw new AgentToolError(
      'STAGE_NOT_ALLOWED',
      `The pipeline stage ${shown}${cut} is not allowed.${alternative} Allowed stages: ${[...ALLOWED_STAGES].join(', ')}.`,
    );
  });
}
