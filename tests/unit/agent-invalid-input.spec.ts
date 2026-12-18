import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { toAgentError, errorText, invalidInput, UNENCODABLE_INPUT_MESSAGE, defaultAgentMessage } from '../../electron/agent/errorMap';
import { invalidInputText } from '../../electron/agent/invalidInput';
import {
  LIMITS,
  assertDistinctField,
  findInputSchema,
  guardFilterShape,
  guardPipeline,
  listCollectionsInputSchema,
} from '../../electron/agent/findOptions';
import { assertPipelineNamespaces } from '../../electron/agent/namespaceGuard';
import { MAX_JSON_DEPTH, MAX_PIPELINE_NESTING, assertDepth, walkStages } from '../../electron/agent/pipelineGuard';
import { assertProposalFields, proposeInputSchema } from '../../electron/agent/proposalInput';
import { runFind } from '../../electron/agent/readOps';
import type { ToolContext } from '../../electron/agent/tools';
import { BSON } from 'mongodb';

/** `<input>: <what is wrong>. <what is accepted>.`: X27 §9.4. */
const SHAPE = /^\S[^:]*: \S.*\. \S.*\.$/s;

function messageOf(fn: () => unknown): string {
  try {
    fn();
  } catch (err) {
    const mapped = toAgentError(err);
    expect(mapped.code).toBe('INVALID_INPUT');
    return mapped.message;
  }
  throw new Error('expected the call to be refused');
}

describe('invalidInputText', () => {
  it('writes the input, what is wrong and what is accepted, each ending in a full stop', () => {
    expect(invalidInputText('limit', 'is too large', 'A number at most 200 is accepted')).toBe('limit: is too large. A number at most 200 is accepted.');
  });

  it('does not double a full stop the caller already wrote', () => {
    expect(invalidInputText('a', 'is wrong.', 'B is accepted.')).toBe('a: is wrong. B is accepted.');
  });

  it('is what invalidInput puts in an INVALID_INPUT error, and keeps its cause', () => {
    const cause = new Error('x');
    const err = invalidInput('filter', 'is not valid', 'An object is accepted', { cause });
    expect(err.code).toBe('INVALID_INPUT');
    expect(err.message).toBe('filter: is not valid. An object is accepted.');
    expect(err.cause).toBe(cause);
    expect(errorText(toAgentError(err))).toBe('INVALID_INPUT: filter: is not valid. An object is accepted.');
  });
});

describe('every INVALID_INPUT an Agent can get is worded the one way', () => {
  const target = { database: 'd', collection: 'c' };
  const sized = (bytes: number) => ({ k: 'x'.repeat(bytes) });
  const nest = (depth: number): unknown => (depth === 0 ? 1 : [nest(depth - 1)]);
  const stage = (op: string, body: unknown = {}) => ({ [op]: body });
  const noop = () => undefined;

  const proposal = {
    sourceDb: 'shop',
    sourceCollection: 'orders',
    sourceField: 'customerId',
    targetDb: 'shop',
    targetCollection: 'customers',
    targetField: '_id',
    reason: 'looks right',
  };

  const sites: Array<[string, () => unknown, RegExp]> = [
    ['a filter over 16 KiB', () => guardFilterShape({ ...target, filter: sized(LIMITS.filterBytes + 1) }), /^filter: /],
    ['a projection over 16 KiB', () => guardFilterShape({ ...target, projection: sized(LIMITS.projectionBytes + 1) }), /^projection: /],
    ['a sort over 16 KiB', () => guardFilterShape({ ...target, sort: sized(LIMITS.sortBytes + 1) }), /^sort: /],
    ['a pipeline over 64 KiB', () => guardPipeline({ ...target, pipeline: sized(LIMITS.pipelineBytes + 1) }), /^pipeline: /],
    ['a filter nested too deeply', () => guardFilterShape({ ...target, filter: nest(MAX_JSON_DEPTH + 1) }), /^filter: /],
    ['a pipeline nested too deeply as JSON', () => guardPipeline({ ...target, pipeline: nest(MAX_JSON_DEPTH + 1) }), /^pipeline: /],
    ['a value nested too deeply, with no name', () => assertDepth(nest(MAX_JSON_DEPTH + 1)), /^input: /],
    ['a distinct field with a null character', () => assertDistinctField('a\u0000b'), /^field: /],
    ['a distinct field with an empty segment', () => assertDistinctField('a..b'), /^field: /],
    ['a distinct field with a segment that starts with $', () => assertDistinctField('a.$b'), /^field: /],
    ['a pipeline that is not an array', () => walkStages({}, noop), /^pipeline: /],
    ['a stage that is not an object', () => walkStages(['x'], noop), /^pipeline\[0\]: /],
    ['a stage with two operators', () => walkStages([{ $match: {}, $sort: {} }], noop), /^pipeline\[0\]: /],
    ['a $facet that is not an object', () => walkStages([stage('$facet', [])], noop), /^pipeline\[0\]: /],
    [
      'pipelines nested too deeply',
      () => {
        let inner: unknown = [stage('$match')];
        for (let i = 0; i <= MAX_PIPELINE_NESTING; i += 1) inner = [stage('$facet', { b: inner })];
        walkStages(inner, noop);
      },
      /^pipeline\[0\]\.\$facet\.b\[0\]/,
    ],
    ['a $lookup that is not an object', () => assertPipelineNamespaces([stage('$lookup', 'x')]), /^pipeline\[0\]: /],
    ['a $graphLookup that is not an object', () => assertPipelineNamespaces([stage('$graphLookup', [])]), /^pipeline\[0\]: /],
    ['a $unionWith that is neither a name nor an object', () => assertPipelineNamespaces([stage('$unionWith', 5)]), /^pipeline\[0\]: /],
    ['a $lookup.from that is not a name', () => assertPipelineNamespaces([stage('$lookup', { from: 5 })]), /^\$lookup\.from: /],
    ['a $unionWith.coll that is not a name', () => assertPipelineNamespaces([stage('$unionWith', { coll: 5 })]), /^\$unionWith\.coll: /],
    [
      'a source field with an empty segment',
      () => assertProposalFields({ ...proposal, sourceField: 'a..b' }),
      /^sourceField: /,
    ],
    ['a name with an unsafe character', () => assertProposalFields({ ...proposal, sourceDb: 'a\u202Eb' }), /^sourceDb: /],
    ['a reason with an unsafe character', () => assertProposalFields({ ...proposal, reason: 'a\u2028b' }), /^reason: /],
    [
      'a pair that points a field at itself',
      () => assertProposalFields({ ...proposal, targetDb: proposal.sourceDb, targetCollection: proposal.sourceCollection, targetField: proposal.sourceField }),
      /^targetField: /,
    ],
  ];

  it.each(sites)('%s', (_name, fn, input) => {
    const message = messageOf(fn);
    expect(message).toMatch(SHAPE);
    expect(message).toMatch(input);
  });

  it('words a value that is not Extended JSON the same way', async () => {
    const refused = await runFind(
      { connectionId: 'x', ...target, filter: { a: { $oid: 'zz' } }, limit: 1, skip: 0, maxKiB: 64 },
      {} as ToolContext,
    ).catch((err: unknown) => err);
    const mapped = toAgentError(refused);
    expect(mapped.code).toBe('INVALID_INPUT');
    expect(mapped.message).toMatch(SHAPE);
    expect(mapped.message).toMatch(/^filter: is not valid Extended JSON\./);
  });

  it('words a field the schema refuses, an unknown tool field and a missing one, the same way', () => {
    const cases: Array<[z.ZodType, unknown]> = [
      [findInputSchema, { connectionId: 'prod', database: 'd', collection: 'c' }],
      [findInputSchema, { connectionId: 'a3f1c7e2-4b0d-4f6a-9d2e-1c5b8a7e6f90', database: 'd', collection: 'c', hint: 1 }],
      [findInputSchema, undefined],
      [listCollectionsInputSchema, {}],
      [proposeInputSchema, { connectionId: 'a3f1c7e2-4b0d-4f6a-9d2e-1c5b8a7e6f90', reason: '' }],
    ];
    for (const [schema, input] of cases) {
      const result = schema.safeParse(input);
      expect(result.success).toBe(false);
      const message = toAgentError(result.error, { input, allowedKeys: ['connectionId'] }).message;
      expect(message).toMatch(SHAPE);
    }
  });

  it('words what the database cannot encode, and a refusal with no text of its own, the same way', () => {
    expect(UNENCODABLE_INPUT_MESSAGE).toMatch(SHAPE);
    expect(defaultAgentMessage('INVALID_INPUT')).toMatch(SHAPE);
    let refused: unknown;
    try {
      BSON.serialize({ 'a\u0000b': 1 });
    } catch (err) {
      refused = err;
    }
    expect(toAgentError(refused)).toEqual({ code: 'INVALID_INPUT', message: UNENCODABLE_INPUT_MESSAGE });
  });
});

describe('no INVALID_INPUT is raised outside the one helper', () => {
  const root = path.resolve(__dirname, '../../electron');

  function sources(dir: string): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) return sources(full);
      return entry.name.endsWith('.ts') ? [full] : [];
    });
  }

  it('builds every INVALID_INPUT error through invalidInput, so a new guard gets the shape for free', () => {
    const raw = /new AgentToolError\(\s*'INVALID_INPUT'/;
    // errorMap.ts holds the helper itself. It is left out of the list rather than
    // expected in it because a mutation run rewrites its source, so the pattern
    // may not match there, and a check that depends on that would fail for no reason.
    const offenders = sources(root)
      .filter((file) => raw.test(fs.readFileSync(file, 'utf8')))
      .map((file) => path.relative(root, file))
      .filter((file) => file !== path.join('agent', 'errorMap.ts'))
      .sort((a, b) => a.localeCompare(b));
    expect(offenders).toEqual([]);
  });
});
