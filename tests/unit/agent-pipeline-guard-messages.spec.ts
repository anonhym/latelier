import { describe, it, expect } from 'vitest';
import {
  ALLOWED_STAGES,
  MAX_PIPELINE_NESTING,
  SERVER_JS_KEYS,
  STAGE_ALTERNATIVES,
  assertNoServerJs,
  assertPipeline,
  walkStages,
} from '../../electron/agent/pipelineGuard';

const stage = (op: string, body: unknown = {}) => ({ [op]: body });

/** `n` levels of $facet inside $facet, the innermost holding `inner`. */
function nestedFacets(n: number, inner: Record<string, unknown>): unknown[] {
  let pipeline: unknown[] = [inner];
  for (let i = 0; i < n; i += 1) pipeline = [{ $facet: { branch: pipeline } }];
  return pipeline;
}

const messageOf = (fn: () => void): string => {
  try {
    fn();
  } catch (err) {
    return (err as Error).message;
  }
  return 'did not throw';
};

const ALLOWED_LINE = `Allowed stages: ${[...ALLOWED_STAGES].join(', ')}.`;
const noop = () => undefined;

describe('what a refused stage says (X27 §17.2)', () => {
  it.each([
    ['$collStats', 'Use count for a document count, collection_stats for sizes and indexes, or collection_schema for the shape.'],
    ['$indexStats', 'list_indexes lists the indexes.'],
    ['$out', 'Agents are read-only.'],
    ['$merge', 'Agents are read-only.'],
    ['$search', 'Atlas Search is not available to Agents.'],
    ['$searchMeta', 'Atlas Search is not available to Agents.'],
    ['$vectorSearch', 'Atlas Search is not available to Agents.'],
  ])('gives %s its alternative, then the allowed stages', (op, alternative) => {
    expect(messageOf(() => assertPipeline([stage(op)]))).toBe(`The pipeline stage ${op} is not allowed. ${alternative} ${ALLOWED_LINE}`);
  });

  it('holds exactly those alternatives', () => {
    expect(Object.keys(STAGE_ALTERNATIVES).sort((a, b) => a.localeCompare(b))).toEqual(
      ['$collStats', '$indexStats', '$merge', '$out', '$search', '$searchMeta', '$vectorSearch'],
    );
  });

  it('gives a stage with no alternative only the allowed stages', () => {
    expect(messageOf(() => assertPipeline([stage('$future')]))).toBe(`The pipeline stage $future is not allowed. ${ALLOWED_LINE}`);
  });

  it('does not take an alternative from the prototype chain', () => {
    for (const op of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      expect(messageOf(() => assertPipeline([JSON.parse(`{"${op}":1}`) as Record<string, unknown>]))).toBe(
        `The pipeline stage ${op} is not allowed. ${ALLOWED_LINE}`,
      );
    }
  });

  it('lists the allowed stages once, in the allowlist’s own order', () => {
    const text = messageOf(() => assertPipeline([stage('$out', 'x')]));
    expect(text.split('Allowed stages: ')).toHaveLength(2);
    expect(text).toContain('$match, $project, $addFields');
    expect(text.endsWith('$setWindowFields, $geoNear.')).toBe(true);
  });

  it('cuts an operator to 64 characters and marks the cut', () => {
    const long = `$${'a'.repeat(100)}`;
    expect(messageOf(() => assertPipeline([stage(long)]))).toBe(`The pipeline stage ${long.slice(0, 64)}... is not allowed. ${ALLOWED_LINE}`);
    const exact = `$${'b'.repeat(63)}`;
    expect(messageOf(() => assertPipeline([stage(exact)]))).toBe(`The pipeline stage ${exact} is not allowed. ${ALLOWED_LINE}`);
  });

  it.each(['$a\nforged: line', '$a\u202Eb', '$a\u200Bb'])('shows an operator with an unsafe character (%j) as unprintable', (op) => {
    expect(messageOf(() => assertPipeline([stage(op)]))).toBe(`The pipeline stage (unprintable) is not allowed. ${ALLOWED_LINE}`);
  });

  it('shows an unprintable operator without a cut mark even when it was also long', () => {
    const op = `$\n${'a'.repeat(100)}`;
    expect(messageOf(() => assertPipeline([stage(op)]))).toBe(`The pipeline stage (unprintable) is not allowed. ${ALLOWED_LINE}`);
  });
});

describe('JS_NOT_ALLOWED names its operator', () => {
  it.each([...SERVER_JS_KEYS])('says %s runs JavaScript and what to use instead', (key) => {
    expect(messageOf(() => assertNoServerJs({ a: { [key]: 'x' } }))).toBe(
      `${key} runs JavaScript on the server and is not allowed. Use $expr instead.`,
    );
  });
});

describe('where in a pipeline an error is', () => {
  it('names the stage by its index at the top', () => {
    expect(messageOf(() => walkStages([stage('$match'), stage('$sort'), { $a: 1, $b: 2 }], noop))).toBe(
      'pipeline[2]: does not have exactly one operator. A stage is an object with exactly one operator.',
    );
    expect(messageOf(() => walkStages([stage('$match'), 'x'], noop))).toBe('pipeline[1]: is not an object. A stage is an object with exactly one operator.');
  });

  it('names a stage inside a $lookup pipeline', () => {
    const pipeline = [stage('$match'), stage('$lookup', { from: 'a', as: 'b', pipeline: [stage('$match'), {}] })];
    expect(messageOf(() => walkStages(pipeline, noop))).toBe(
      'pipeline[1].$lookup.pipeline[1]: does not have exactly one operator. A stage is an object with exactly one operator.',
    );
  });

  it('names a stage inside a $unionWith pipeline', () => {
    expect(messageOf(() => walkStages([stage('$unionWith', { coll: 'a', pipeline: [7] })], noop))).toBe(
      'pipeline[0].$unionWith.pipeline[0]: is not an object. A stage is an object with exactly one operator.',
    );
  });

  it('names a stage inside a $facet branch by the branch key', () => {
    const pipeline = [stage('$facet', { first: [stage('$match')], second: [stage('$match'), stage('$match'), stage('$match'), {}] })];
    expect(messageOf(() => walkStages(pipeline, noop))).toBe('pipeline[0].$facet.second[3]: does not have exactly one operator. A stage is an object with exactly one operator.');
  });

  it('cuts a $facet key to 64 characters and hides one with an unsafe character', () => {
    expect(messageOf(() => walkStages([stage('$facet', { ['k'.repeat(100)]: [{}] })], noop))).toBe(
      `pipeline[0].$facet.${'k'.repeat(64)}[0]: does not have exactly one operator. A stage is an object with exactly one operator.`,
    );
    expect(messageOf(() => walkStages([stage('$facet', { 'a\nforged': [{}] })], noop))).toBe(
      'pipeline[0].$facet.(unprintable)[0]: does not have exactly one operator. A stage is an object with exactly one operator.',
    );
  });

  it('names a facet nested in a lookup nested in a facet, three levels down', () => {
    const pipeline = [
      { $facet: { a: [stage('$match'), { $lookup: { from: 'x', as: 'y', pipeline: [{ $facet: { b: [stage('$match'), 'x'] } }] } }] } },
    ];
    expect(messageOf(() => walkStages(pipeline, noop))).toBe(
      'pipeline[0].$facet.a[1].$lookup.pipeline[0].$facet.b[1]: is not an object. A stage is an object with exactly one operator.',
    );
  });

  it('names a nested value that is not a pipeline, a malformed $facet and a pipeline nested too deeply', () => {
    expect(messageOf(() => walkStages([stage('$lookup', { pipeline: 'x' })], noop))).toBe(
      'pipeline[0].$lookup.pipeline: is not an array. A pipeline is an array of stages.',
    );
    expect(messageOf(() => walkStages([stage('$match'), stage('$facet', [])], noop))).toBe('pipeline[1]: has a $facet that is not an object of pipelines. A $facet takes an object whose values are pipelines.');
    const tooDeep = messageOf(() => walkStages(nestedFacets(MAX_PIPELINE_NESTING + 1, stage('$match')), noop));
    expect(tooDeep.startsWith('pipeline[0].$facet.branch[0]')).toBe(true);
    expect(tooDeep.endsWith(': is nested too deeply. Pipelines nested at most 16 levels deep are accepted.')).toBe(true);
    expect(messageOf(() => walkStages('x', noop))).toBe('pipeline: is not an array. A pipeline is an array of stages.');
  });

  it('hands the visitor the stage’s path', () => {
    const paths: string[] = [];
    walkStages([stage('$match'), stage('$lookup', { pipeline: [stage('$sort')] })], (_op, _body, path) => paths.push(path));
    expect(paths).toEqual(['pipeline[0]', 'pipeline[1]', 'pipeline[1].$lookup.pipeline[0]']);
  });
});
