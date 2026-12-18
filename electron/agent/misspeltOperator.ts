/**
 * Names the operator or stage an Agent misspelt, and only that (X27 §17.2).
 *
 * A server's reply can echo values, namespaces and hosts, so none of it is
 * forwarded. The one narrow exception: when the reply says an operator or stage
 * is unknown, and an exact `$name` token in it is a key the Agent itself sent in
 * its filter, projection, sort or pipeline, the app may repeat that token back.
 * The token is the Agent's own text, so nothing the server holds can leak
 * through it. A token that is not an object key of the Agent's input is never
 * echoed, and neither is a string value such as `"$price"`.
 */

/** A `$name` an Agent could have written as an operator or stage. Flat on purpose: no backtracking. */
const TOKEN = /\$[A-Za-z0-9_]{1,64}/g;

/** How much of a reply is looked at: a reply is never read past what a message plausibly holds. */
const MAX_REPLY_CHARS = 8192;

/** The input fields an operator can be misspelt in. */
const OPERATOR_FIELDS = ['filter', 'projection', 'sort', 'pipeline'] as const;

/** How deep an input is walked: past it, keys are not collected, so a hostile nesting costs a bounded walk. */
const MAX_DEPTH = 64;

const UNRECOGNIZED_STAGE_CODE = 40324;

/**
 * The server codes whose reply can say an operator or stage is unknown, each
 * with the server's own wording for it. A reply counts only when the code and
 * the wording both match: BadValue (2) and the two `Location` codes also report
 * other failures. The token is looked for after the wording, because a reply
 * such as "Invalid $project :: caused by :: Unknown expression $foo" names the
 * stage it was in first, and that is not what was misspelt.
 */
const UNKNOWN_PHRASES: ReadonlyMap<number, RegExp> = new Map<number, RegExp>([
  [2, /unknown (?:top level )?operator/i], // BadValue: a query operator
  [168, /unrecognized expression/i], // InvalidPipelineOperator: an expression operator
  [UNRECOGNIZED_STAGE_CODE, /unrecognized pipeline stage name/i],
  [31325, /unknown expression/i], // an expression in a projection or $project
  [15952, /unknown group operator/i], // an accumulator in $group
]);

export type MisspeltKind = 'operator' | 'stage';

export interface Misspelt {
  token: string;
  kind: MisspeltKind;
}

interface AgentKeys {
  /** Every `$`-key of an object, at any depth, in the four fields. */
  keys: Set<string>;
  /** The keys of the objects that are the stages of a top-level `pipeline`. */
  stages: Set<string>;
}

function collect(value: unknown, keys: Set<string>, depth: number): void {
  if (depth > MAX_DEPTH || typeof value !== 'object' || value === null) return;
  // An array's own keys are its indexes, so walking it as an object visits its items and adds no `$` key.
  for (const [key, child] of Object.entries(value)) {
    if (key.startsWith('$')) keys.add(key);
    collect(child, keys, depth + 1);
  }
}

/** The `$`-keys the Agent sent as object keys. A value that is a string never counts. */
function agentKeys(input: unknown): AgentKeys {
  const found: AgentKeys = { keys: new Set(), stages: new Set() };
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return found;
  const record = input as Record<string, unknown>;
  for (const field of OPERATOR_FIELDS) collect(record[field], found.keys, 0);
  const pipeline = record.pipeline;
  if (Array.isArray(pipeline)) {
    // A stage that is not an object has no `$` key to add: its keys are indexes.
    for (const stage of pipeline) {
      if (typeof stage !== 'object' || stage === null) continue;
      for (const key of Object.keys(stage)) found.stages.add(key);
    }
  }
  return found;
}

/**
 * The first token in the server's reply, after its wording for an unknown
 * operator or stage, that is also a `$`-key of what the Agent sent. Null in
 * every other case, which gives the generic text. The reply is read here and
 * nothing of it leaves but a token that is the Agent's own.
 */
export function misspeltToken(serverCode: number, replyMessage: string, agentInput: unknown): Misspelt | null {
  const phrase = UNKNOWN_PHRASES.get(serverCode);
  if (phrase === undefined) return null;
  const reply = replyMessage.slice(0, MAX_REPLY_CHARS);
  const said = phrase.exec(reply);
  if (said === null) return null;
  const sent = agentKeys(agentInput);
  for (const match of reply.slice(said.index + said[0].length).matchAll(TOKEN)) {
    const token = match[0];
    if (!sent.keys.has(token)) continue;
    const kind: MisspeltKind = serverCode === UNRECOGNIZED_STAGE_CODE || sent.stages.has(token) ? 'stage' : 'operator';
    return { token, kind };
  }
  return null;
}

/** The sentence an error result carries for a misspelt token, or null when there is none. */
export function misspeltSentence(found: Misspelt | null): string | null {
  return found === null ? null : `Unknown ${found.kind} ${found.token}.`;
}
