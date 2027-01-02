// X30 §5.2: an Agent Read Log row as Activity shows it — its result in words,
// and what Open as query (or History's Load) may fill a tab with.
import { describe, expect, it } from 'vitest';
import { Decimal128, Long, ObjectId } from 'bson';
import {
  callMatches,
  callsQuery,
  deletedConnectionText,
  inWindow,
  withinWindow,
  compareCallRows,
  insertCallRow,
  endReasonWords,
  reachedConnections,
  canOpenAsQuery,
  findSeedPayload,
  outcomeTint,
  outcomeWords,
  querySeed,
  queryRequestSeed,
  requestText,
  resultText,
  rowKind,
  shortId,
  targetText,
  toldDetail,
} from '../../src/features/agents/activityRow';
import { themeVars } from '../../src/theme/themeVars';
import { hydrateFindPayload } from '../../src/pages/Workspace/legacyBuilder';
import { compileFindOptions, emptyBuilder } from '../../src/pages/Workspace/builder';
import { ejsonParse, ejsonStringify } from '../../src/utils/ejson';
import { FAILED_CODES, REFUSED_CODES } from '../../src/features/agents/outcomeClass';
import { callRow } from '../helpers/agentProposalFixture';
import type { AgentSessionReach } from '@shared/types';

const req = (args: Record<string, unknown>) =>
  ejsonStringify({ connectionId: 'c-shop', database: 'shop', collection: 'orders', ...args });

describe('result text', () => {
  it('reads documents and time for an ok call, one document singular', () => {
    expect(resultText(callRow())).toBe('50 documents · 38 ms');
    expect(resultText(callRow({ docCount: 1, durationMs: 2 }))).toBe('1 document · 2 ms');
  });

  it.each([
    ['find', 'documents'],
    ['aggregate', 'documents'],
    ['distinct', 'values'],
    ['collection_schema', 'documents sampled'],
    ['describe_collection', 'documents sampled'],
    ['describe_database', 'collections'],
    ['search_catalog', 'matches'],
    ['list_connections', 'Connections'],
    ['list_databases', 'databases'],
    ['list_collections', 'collections'],
    ['list_indexes', 'indexes'],
    ['list_references', 'rules'],
    ['suggest_references', 'documents sampled'],
    ['propose_reference_rule', 'Proposals'],
    ['server_info', 'items'],
  ])('counts what %s returns as %s', (tool, noun) => {
    expect(resultText(callRow({ tool, docCount: 3 }))).toBe(`3 ${noun} · 38 ms`);
  });

  it.each([
    ['find', 'document'],
    ['aggregate', 'document'],
    ['distinct', 'value'],
    ['collection_schema', 'document sampled'],
    ['describe_collection', 'document sampled'],
    ['describe_database', 'collection'],
    ['search_catalog', 'match'],
    ['list_connections', 'Connection'],
    ['list_databases', 'database'],
    ['list_collections', 'collection'],
    ['list_indexes', 'index'],
    ['list_references', 'rule'],
    ['suggest_references', 'document sampled'],
    ['propose_reference_rule', 'Proposal'],
    ['server_info', 'item'],
  ])('reads one result of %s as one %s', (tool, noun) => {
    expect(resultText(callRow({ tool, docCount: 1 }))).toBe(`1 ${noun} · 38 ms`);
  });

  it('reads a count as one count, whatever number it holds', () => {
    expect(resultText(callRow({ tool: 'count', docCount: 18_204 }))).toBe('1 count · 38 ms');
    // show_query reads nothing: its row says what it did, never "0 items" (X30 §20).
    expect(resultText(callRow({ tool: 'show_query', docCount: 0 }))).toBe('filed a query request · 38 ms');
    expect(resultText(callRow({ tool: 'open_in_latelier', docCount: 0 }))).toBe("shown in L'Atelier · 38 ms");
    expect(resultText(callRow({ tool: 'show_query', outcome: 'QUERY_LIMIT' }))).toBe('refused · too many queries waiting');
  });

  it('says a result was cut at the limit, with the limit', () => {
    expect(resultText(callRow({ truncated: true, docCount: 50, appliedLimits: ['limit'] }))).toBe('50 documents · cut at the limit (50)');
  });

  it('says a size cut without a number, whatever the stored size or cap', () => {
    for (const bytes of [60_000, 65_536, 65_537, 1_048_576, 1_049_600]) {
      expect(resultText(callRow({ truncated: true, docCount: 12, bytes, appliedLimits: ['bytes'] }))).toBe('12 documents · cut at the size limit');
    }
  });

  it.each(['collection_schema', 'describe_collection', 'suggest_references', 'list_connections'])(
    'words a limit cut of %s as the limit alone, since its count is not the cap',
    (tool) => {
      expect(resultText(callRow({ tool, truncated: true, docCount: 37, appliedLimits: ['limit'] }))).toMatch(/ · cut at the limit$/);
      expect(resultText(callRow({ tool, truncated: true, docCount: 37, appliedLimits: ['limit', 'bytes'] }))).toMatch(/ · cut at the limit and the size limit$/);
    },
  );

  it('names both causes when both hit, limit first', () => {
    expect(resultText(callRow({ truncated: true, docCount: 200, bytes: 70_000, appliedLimits: ['limit', 'bytes'] }))).toBe(
      '200 documents · cut at the limit (200) and the size limit',
    );
  });

  it('says only "cut" for a legacy row that stored no reason, and keeps the count word', () => {
    expect(resultText(callRow({ truncated: true, docCount: 7, appliedLimits: null }))).toBe('7 documents · cut');
    expect(resultText(callRow({ truncated: true, tool: 'count', appliedLimits: null }))).toBe('1 count · cut');
  });

  it('ignores a stored reason on a row that was not cut', () => {
    expect(resultText(callRow({ truncated: false, appliedLimits: ['limit'] }))).toBe('50 documents · 38 ms');
  });

  it('reads a refusal in words', () => {
    expect(resultText(callRow({ outcome: 'NOT_OPEN' }))).toBe('refused · not open');
    expect(resultText(callRow({ outcome: 'JS_NOT_ALLOWED' }))).toBe('refused · server-side JavaScript');
  });

  it('reads a runtime failure as failed, never as refused, whatever its counters say', () => {
    expect(resultText(callRow({ outcome: 'TIMEOUT' }))).toBe('failed · timed out');
    expect(resultText(callRow({ outcome: 'UNREACHABLE' }))).toBe('failed · server unreachable');
    expect(resultText(callRow({ outcome: 'INTERNAL' }))).toBe('failed · internal error');
    expect(resultText(callRow({ outcome: 'DB_ERROR', truncated: true }))).toBe('failed · database error');
    expect(resultText(callRow({ outcome: 'NOT_SHARED', truncated: true }))).toBe('refused · not shared');
  });

  it('reads an outcome a later version adds as failed, in its own words', () => {
    expect(resultText(callRow({ outcome: 'FUTURE_CODE' }))).toBe('failed · FUTURE_CODE');
  });

  it('reads a paused call as asking the user to open its Connection', () => {
    expect(resultText(callRow({ outcome: 'INPUT_REQUIRED' }))).toBe('asked you to open Shop (prod)');
    expect(resultText(callRow({ outcome: 'INPUT_REQUIRED', connectionName: null }))).toBe('asked you to open the Connection');
  });

  it('puts every refusal and failure code in words and leaves an unknown code as it is', () => {
    const words: Record<string, string> = {
      NOT_SHARED: 'not shared',
      NOT_OPEN: 'not open',
      ACCESS_OFF: 'Agent Access off',
      NAMESPACE_DENIED: 'database or collection not allowed',
      STAGE_NOT_ALLOWED: 'stage not allowed',
      JS_NOT_ALLOWED: 'server-side JavaScript',
      INVALID_INPUT: 'invalid input',
      BUSY: 'busy',
      TIMEOUT: 'timed out',
      CANCELLED: 'cancelled',
      UNREACHABLE: 'server unreachable',
      INTERNAL: 'internal error',
      DB_ERROR: 'database error',
      PROPOSAL_DECLINED: 'pair declined',
      ALREADY_CONFIGURED: 'already configured',
      PROPOSAL_LIMIT: 'too many open Proposals',
      NOTE_HAS_VALUE: 'Note holds a value',
      QUERY_DECLINED: 'query declined',
      QUERY_LIMIT: 'too many queries waiting',
    };
    for (const [code, text] of Object.entries(words)) expect(outcomeWords(code)).toBe(text);
    expect(outcomeWords('SOMETHING_NEW')).toBe('SOMETHING_NEW');
    // Inherited keys are not codes.
    expect(outcomeWords('toString')).toBe('toString');
  });

  it('puts every code the Agent can receive in words of its own', () => {
    for (const code of [...REFUSED_CODES, ...FAILED_CODES]) expect(outcomeWords(code)).not.toBe(code);
  });

  it('classes rows as X27 §17.5 does', () => {
    expect(rowKind({ outcome: 'ok' })).toBe('ok');
    expect(rowKind({ outcome: 'INPUT_REQUIRED' })).toBe('asked');
    expect(rowKind({ outcome: 'NOT_OPEN' })).toBe('refused');
    expect(rowKind({ outcome: 'TIMEOUT' })).toBe('failed');
  });

  it('tints a refusal with the warning colours and a failure with the error colours, and nothing else', () => {
    expect(outcomeTint('refused')).toEqual({ background: themeVars.warnSoft, color: themeVars.warnText });
    expect(outcomeTint('failed')).toEqual({ background: themeVars.redSoft, color: themeVars.redText });
    expect(outcomeTint('ok')).toBeNull();
    expect(outcomeTint('asked')).toBeNull();
  });

  it('tells what the Agent was told for a refused or failed row, with the server code when there is one', () => {
    const db = callRow({ outcome: 'DB_ERROR', serverCode: 2, codeName: 'BadValue', errorMessage: 'DB_ERROR: x' });
    expect(toldDetail(db, false)).toEqual({ text: 'DB_ERROR: x', serverCode: 'server code 2 BadValue' });
    expect(toldDetail({ ...db, codeName: null }, false)).toEqual({ text: 'DB_ERROR: x', serverCode: 'server code 2' });
    expect(toldDetail({ ...db, serverCode: null, codeName: null }, false)).toEqual({ text: 'DB_ERROR: x', serverCode: null });
    // Code zero is a code: only null means there is none.
    expect(toldDetail({ ...db, serverCode: 0 }, false)?.serverCode).toBe('server code 0 BadValue');
    expect(toldDetail(callRow({ outcome: 'NOT_OPEN', errorMessage: 'NOT_OPEN: y' }), false)).toEqual({ text: 'NOT_OPEN: y', serverCode: null });
    // An empty text is a text, not a missing one.
    expect(toldDetail(callRow({ outcome: 'INTERNAL', errorMessage: '' }), false)?.text).toBe('');
  });

  it('says no detail was recorded for an error row without a text, and that it is being read for a pushed one', () => {
    expect(toldDetail(callRow({ outcome: 'TIMEOUT', errorMessage: null }), false)).toEqual({ text: 'No detail recorded', serverCode: null });
    expect(toldDetail(callRow({ outcome: 'TIMEOUT', errorMessage: null, serverCode: 50, codeName: 'MaxTimeMSExpired' }), true)).toEqual({
      text: 'Reading…',
      serverCode: 'server code 50 MaxTimeMSExpired',
    });
    // A text already read wins over the pending mark.
    expect(toldDetail(callRow({ outcome: 'TIMEOUT', errorMessage: 'TIMEOUT: z' }), true)?.text).toBe('TIMEOUT: z');
  });

  it('has nothing to tell for an ok row or a paused call, even with a text on it', () => {
    expect(toldDetail(callRow(), false)).toBeNull();
    expect(toldDetail(callRow({ outcome: 'INPUT_REQUIRED', errorMessage: 'x' }), false)).toBeNull();
  });

  it('names the target as the Connection, then database.collection, the Connection always shown', () => {
    expect(targetText(callRow())).toBe('Shop (prod) › shop.orders');
    expect(targetText(callRow({ collection: null }))).toBe('Shop (prod) › shop');
    expect(targetText(callRow({ database: null }))).toBe('Shop (prod) › orders');
    expect(targetText(callRow({ database: null, collection: null }))).toBe('Shop (prod)');
  });

  it('says "(deleted Connection <short id>)" for a row that names a Connection with no name, and leaves a row with none out', () => {
    expect(targetText(callRow({ connectionId: '1a2b3c4d-0000-4000-8000-000000000000', connectionName: null }))).toBe('(deleted Connection 1a2b3c4d) › shop.orders');
    expect(targetText(callRow({ connectionId: '1a2b3c4d-0000-4000-8000-000000000000', database: null, collection: null, connectionName: null }))).toBe(
      '(deleted Connection 1a2b3c4d)',
    );
    expect(deletedConnectionText('abc')).toBe('(deleted Connection abc)');
    expect(targetText(callRow({ connectionId: null, connectionName: null }))).toBe('shop.orders');
    expect(targetText(callRow({ connectionId: null, connectionName: null, database: null, collection: null }))).toBe('');
    // A name with no id is still a name.
    expect(targetText(callRow({ connectionId: null, connectionName: 'Shop' }))).toBe('Shop › shop.orders');
  });

  it('shortens a session id', () => {
    expect(shortId('0123456789abcdef')).toBe('01234567');
    expect(shortId(null)).toBe('');
    expect(shortId(undefined)).toBe('');
  });
});

describe('requestText', () => {
  it('indents the request and keeps a big number as written', () => {
    expect(requestText(callRow({ request: '{"filter":{"n":9007199254740993}}' }))).toBe('{\n  "filter": {\n    "n": 9007199254740993\n  }\n}');
  });

  it('shows text that is not JSON as stored, and nothing when none was stored', () => {
    expect(requestText(callRow({ request: 'not json' }))).toBe('not json');
    expect(requestText(callRow({ request: null }))).toBeNull();
  });
});

describe('queryRequestSeed (X30 §20)', () => {
  const target = { connectionId: 'c-shop', database: 'shop', collection: 'orders' };

  it('fills a find tab from what main held, as Open as query reads a call', () => {
    expect(queryRequestSeed({ kind: 'find', ...target, request: '{"filter":{"status":"open"},"sort":{"at":-1},"projection":{"_id":0},"limit":20,"skip":40}' })).toEqual({
      kind: 'find',
      ...target,
      queryRaw: '{"status":"open"}',
      sort: '{"at":-1}',
      projectionRaw: '{"_id":0}',
      limit: '20',
      skip: '40',
    });
  });

  it('fills an empty filter for a find sent without one', () => {
    expect(queryRequestSeed({ kind: 'find', ...target, request: '{}' })).toMatchObject({ kind: 'find', queryRaw: '{}', sort: '', projectionRaw: '', limit: '', skip: '' });
  });

  it('fills an aggregation tab with its stages', () => {
    const seed = queryRequestSeed({ kind: 'aggregate', ...target, request: '{"pipeline":[{"$match":{"a":1}},{"$limit":5}]}' });
    expect(seed?.kind).toBe('aggregate');
    expect(seed?.kind === 'aggregate' && seed.stages.map((s) => s.op)).toEqual(['$match', '$limit']);
  });

  it('opens nothing it cannot read, or a stage that writes', () => {
    expect(queryRequestSeed({ kind: 'find', ...target, request: 'not json' })).toBeNull();
    expect(queryRequestSeed({ kind: 'find', ...target, request: '[]' })).toBeNull();
    expect(queryRequestSeed({ kind: 'aggregate', ...target, request: '{"pipeline":[{"$out":"x"}]}' })).toBeNull();
  });
});

describe('querySeed', () => {
  it('seeds a find with its filter, sort and projection as Filter Bar text', () => {
    const seed = querySeed(callRow({ request: req({ filter: { status: 'shipped' }, sort: { at: -1 }, projection: { _id: 0 }, limit: 5 }) }));
    expect(seed).toEqual({
      kind: 'find',
      connectionId: 'c-shop',
      database: 'shop',
      collection: 'orders',
      queryRaw: '{"status":"shipped"}',
      sort: '{"at":-1}',
      projectionRaw: '{"_id":0}',
      limit: '5',
      skip: '',
    });
  });

  it('carries the skip the Agent sent, from 1 to the 10,000 X27 allows, and none otherwise', () => {
    const skipOf = (skip: unknown) => (querySeed(callRow({ request: req(skip === undefined ? {} : { skip }) })) as { skip: string }).skip;
    expect(skipOf(1)).toBe('1');
    expect(skipOf(10_000)).toBe('10000');
    expect(skipOf(10_001)).toBe('');
    expect(skipOf(0)).toBe('');
    expect(skipOf(-5)).toBe('');
    expect(skipOf(2.5)).toBe('');
    expect(skipOf('30')).toBe('');
    expect(skipOf(undefined)).toBe('');
  });

  it('reads a skip however the request wrote the number', () => {
    const skipOf = (token: string) =>
      (querySeed(callRow({ request: `{"connectionId":"c-shop","database":"shop","collection":"orders","skip":${token}}` })) as { skip: string }).skip;
    expect(skipOf('50')).toBe('50');
    expect(skipOf('{"$numberInt":"50"}')).toBe('50');
    expect(skipOf('{"$numberLong":"7"}')).toBe('7');
    expect(skipOf('{"$numberDouble":"7.0"}')).toBe('7');
    expect(skipOf('{"$numberDouble":"2.5"}')).toBe('');
  });

  it('carries the limit the Agent sent, and none when it sent none or something that is not a positive integer', () => {
    const limitOf = (limit: unknown) => (querySeed(callRow({ request: req(limit === undefined ? {} : { limit }) })) as { limit: string }).limit;
    expect(limitOf(200)).toBe('200');
    expect(limitOf(undefined)).toBe('');
    expect(limitOf(0)).toBe('');
    expect(limitOf(2.5)).toBe('');
    expect(limitOf('7')).toBe('');
  });

  it('reads a limit however the request wrote the number', () => {
    const limitOf = (token: string) =>
      (querySeed(callRow({ request: `{"connectionId":"c-shop","database":"shop","collection":"orders","limit":${token}}` })) as { limit: string }).limit;
    expect(limitOf('1')).toBe('1');
    expect(limitOf('{"$numberInt":"1"}')).toBe('1');
    expect(limitOf('{"$numberLong":"7"}')).toBe('7');
    expect(limitOf('{"$numberDouble":"7.0"}')).toBe('7');
    expect(limitOf('{"$numberDouble":"2.5"}')).toBe('');
    expect(limitOf('{"$numberInt":"0"}')).toBe('');
    expect(limitOf('{"$oid":"507f1f77bcf86cd799439011"}')).toBe('');
    expect(limitOf('null')).toBe('');
    expect(limitOf('2.5')).toBe('');
    expect(limitOf('0')).toBe('');
    expect(limitOf('-3')).toBe('');
  });

  it('reads a limit sent as plain JSON too', () => {
    const plain = JSON.stringify({ connectionId: 'c-shop', database: 'shop', collection: 'orders', limit: 9 });
    expect(querySeed(callRow({ request: plain }))).toMatchObject({ limit: '9' });
  });

  it('gives a count no limit and no skip: it takes a filter only', () => {
    const seed = querySeed(callRow({ tool: 'count', request: req({ filter: { a: 1 }, limit: 9, skip: 30 }) }));
    expect(seed).toMatchObject({ kind: 'find', limit: '', skip: '' });
  });

  it('seeds an empty filter and blank sort and projection when the Agent sent none', () => {
    expect(querySeed(callRow({ request: req({}) }))).toMatchObject({ queryRaw: '{}', sort: '', projectionRaw: '' });
  });

  it('seeds a count with its filter only', () => {
    const seed = querySeed(callRow({ tool: 'count', request: req({ filter: { a: 1 }, sort: { b: 1 }, projection: { c: 1 } }) }));
    expect(seed).toMatchObject({ kind: 'find', queryRaw: '{"a":1}', sort: '', projectionRaw: '' });
  });

  it('seeds an aggregate with one stage per pipeline entry, enabled, numbered from one', () => {
    const seed = querySeed(callRow({ tool: 'aggregate', request: req({ pipeline: [{ $match: { a: 1 } }, { $limit: 5 }] }) }));
    expect(seed).toEqual({
      kind: 'aggregate',
      connectionId: 'c-shop',
      database: 'shop',
      collection: 'orders',
      stages: [
        { id: 1, op: '$match', body: '{"a":1}', enabled: true },
        { id: 2, op: '$limit', body: '5', enabled: true },
      ],
    });
  });

  it('offers nothing for a refused, paused, or cut call, or another tool', () => {
    expect(querySeed(callRow({ outcome: 'NOT_OPEN' }))).toBeNull();
    expect(querySeed(callRow({ outcome: 'INPUT_REQUIRED' }))).toBeNull();
    expect(querySeed(callRow({ requestTruncated: true }))).toBeNull();
    expect(querySeed(callRow({ request: null }))).toBeNull();
    for (const tool of ['explain_find', 'collection_schema', 'list_indexes', 'propose_reference_rule']) {
      expect(canOpenAsQuery(callRow({ tool }))).toBe(false);
    }
    expect(canOpenAsQuery(callRow())).toBe(true);
    expect(canOpenAsQuery(callRow({ tool: 'count' }))).toBe(true);
    expect(canOpenAsQuery(callRow({ tool: 'aggregate', request: req({ pipeline: [] }) }))).toBe(true);
  });

  it('offers nothing when the row has no Connection, database or collection', () => {
    expect(querySeed(callRow({ connectionId: null }))).toBeNull();
    expect(querySeed(callRow({ database: null }))).toBeNull();
    expect(querySeed(callRow({ collection: null }))).toBeNull();
  });

  it('offers nothing for a request that does not parse into the tool’s shape', () => {
    expect(querySeed(callRow({ request: 'not json' }))).toBeNull();
    expect(querySeed(callRow({ request: '[1,2]' }))).toBeNull();
    expect(querySeed(callRow({ request: '"text"' }))).toBeNull();
    expect(querySeed(callRow({ request: req({ filter: [1] }) }))).toBeNull();
    expect(querySeed(callRow({ request: req({ filter: 'x' }) }))).toBeNull();
    expect(querySeed(callRow({ request: req({ sort: 1 }) }))).toBeNull();
    expect(querySeed(callRow({ request: req({ projection: [] }) }))).toBeNull();
    // The filter must be a plain document, not a BSON value.
    expect(querySeed(callRow({ request: req({ filter: new ObjectId('65a1b2c3d4e5f60718293a4b') }) }))).toBeNull();
    expect(querySeed(callRow({ tool: 'aggregate', request: req({}) }))).toBeNull();
    expect(querySeed(callRow({ tool: 'aggregate', request: req({ pipeline: { $match: {} } }) }))).toBeNull();
    expect(querySeed(callRow({ tool: 'aggregate', request: req({ pipeline: [{ $match: {}, $limit: 1 }] }) }))).toBeNull();
    expect(querySeed(callRow({ tool: 'aggregate', request: req({ pipeline: [{}] }) }))).toBeNull();
    expect(querySeed(callRow({ tool: 'aggregate', request: req({ pipeline: [5] }) }))).toBeNull();
  });

  it('never seeds a pipeline that writes', () => {
    for (const op of ['$out', '$merge']) {
      expect(querySeed(callRow({ tool: 'aggregate', request: req({ pipeline: [{ $match: {} }, { [op]: 'x' }] }) }))).toBeNull();
    }
  });

  it('reads only the request’s own keys', () => {
    const request = '{"connectionId":"c","database":"shop","collection":"orders","__proto__":{"filter":{"evil":1}}}';
    expect(querySeed(callRow({ request }))).toMatchObject({ queryRaw: '{}' });
    const agg = '{"__proto__":{"pipeline":[{"$match":{}}]}}';
    expect(querySeed(callRow({ tool: 'aggregate', request: agg }))).toBeNull();
  });
});

describe('the seed loads into the tab the runner then sends unchanged', () => {
  it('keeps ObjectId, Date, a Long past 2^53 and a Decimal128 through hydrate and compile', () => {
    const filter = {
      _id: new ObjectId('65a1b2c3d4e5f60718293a4b'),
      at: { $gte: new Date('2026-01-02T03:04:05.678Z') },
      big: Long.fromString('9007199254740993'),
      price: Decimal128.fromString('19.99'),
      n: 7,
    };
    const sort = { at: -1, _id: 1 };
    const projection = { _id: 0, at: 1 };
    const seed = querySeed(callRow({ request: req({ filter, sort, projection }) }));
    expect(seed?.kind).toBe('find');
    if (seed?.kind !== 'find') return;
    const patch = hydrateFindPayload(findSeedPayload(seed), { ...emptyBuilder(), limit: '20', collation: '{"locale":"fr"}' });
    // The runner sends `queryRaw` as the filter, and the compiled sort and
    // projection; compared as the canonical EJSON main receives.
    const wire = (text: string) => ejsonStringify(ejsonParse(text));
    expect(wire(patch.queryRaw)).toBe(ejsonStringify(filter));
    const compiled = compileFindOptions(patch.builder);
    expect(wire(compiled.sort!)).toBe(ejsonStringify(sort));
    expect(wire(compiled.projection!)).toBe(ejsonStringify(projection));
    // The Agent sent no limit, and nothing else of the tab's query is kept.
    expect(compiled.limit).toBeNull();
    expect(compiled.collation).toBeUndefined();
  });

  it('runs a find from the skip the Agent sent, and from none otherwise', () => {
    const skipOf = (request: Record<string, unknown>, current = '') => {
      const seed = querySeed(callRow({ request: req(request) }));
      if (seed?.kind !== 'find') throw new Error('expected a find seed');
      return compileFindOptions(hydrateFindPayload(findSeedPayload(seed), { ...emptyBuilder(), skip: current }).builder).skip;
    };
    expect(skipOf({ filter: { a: 1 }, skip: 50 })).toBe(50);
    // The tab's own skip is not the Agent's.
    expect(skipOf({ filter: { a: 1 } }, '200')).toBe(0);
  });

  it('runs a find with the limit the Agent sent', () => {
    const seed = querySeed(callRow({ request: req({ filter: { a: 1 }, limit: 5 }) }));
    if (seed?.kind !== 'find') throw new Error('expected a find seed');
    const patch = hydrateFindPayload(findSeedPayload(seed), { ...emptyBuilder(), limit: '20' });
    expect(compileFindOptions(patch.builder).limit).toBe(5);
  });

  it('compiles a count’s seed to no sort and no projection', () => {
    const seed = querySeed(callRow({ tool: 'count', request: req({}) }));
    if (seed?.kind !== 'find') throw new Error('expected a find seed');
    const patch = hydrateFindPayload(findSeedPayload(seed), { ...emptyBuilder(), sort: '{"x":1}', projectionRaw: '{"y":1}' });
    expect(patch.queryRaw).toBe('{}');
    const compiled = compileFindOptions(patch.builder);
    expect(compiled.sort).toBeUndefined();
    expect(compiled.projection).toBeUndefined();
  });

  it('writes the payload as a saved find with a blank builder around the seed', () => {
    expect(
      findSeedPayload({ kind: 'find', connectionId: 'c', database: 'd', collection: 'e', queryRaw: '{"a":1}', sort: '{"b":1}', projectionRaw: '{"c":1}', limit: '7', skip: '40' }),
    ).toEqual({
      kind: 'find',
      queryRaw: '{"a":1}',
      builder: { conditions: [], logic: 'AND', sort: '{"b":1}', limit: '7', projection: [], projectionRaw: '{"c":1}', skip: '40' },
    });
  });
});

describe('callMatches', () => {
  const call = callRow({ sessionId: 's1', tokenId: 't1', connectionId: 'c-shop', database: 'shop', collection: 'orders', tool: 'find' });

  it('matches every field the filter names, and ignores the ones it leaves out', () => {
    expect(callMatches(call, { outcome: 'all' })).toBe(true);
    expect(callMatches(call, { outcome: 'all', sessionId: 's1', tokenId: 't1', connectionId: 'c-shop', database: 'shop', collection: 'orders', tool: 'find' })).toBe(true);
    expect(callMatches(call, { outcome: 'all', sessionId: 's2' })).toBe(false);
    expect(callMatches(call, { outcome: 'all', tokenId: 't2' })).toBe(false);
    expect(callMatches(call, { outcome: 'all', connectionId: 'c2' })).toBe(false);
    expect(callMatches(call, { outcome: 'all', database: 'crm' })).toBe(false);
    expect(callMatches(call, { outcome: 'all', collection: 'customers' })).toBe(false);
    expect(callMatches(call, { outcome: 'all', tool: 'count' })).toBe(false);
  });

  it('filters by outcome as main does: refused and failed partition the errors, and a paused call is neither', () => {
    const refused = callRow({ outcome: 'NOT_OPEN' });
    const failed = callRow({ outcome: 'TIMEOUT' });
    const future = callRow({ outcome: 'FUTURE_CODE' });
    const paused = callRow({ outcome: 'INPUT_REQUIRED' });
    expect(callMatches(failed, { outcome: 'failed' })).toBe(true);
    expect(callMatches(future, { outcome: 'failed' })).toBe(true);
    expect(callMatches(future, { outcome: 'refused' })).toBe(false);
    expect(callMatches(failed, { outcome: 'refused' })).toBe(false);
    expect(callMatches(refused, { outcome: 'failed' })).toBe(false);
    expect(callMatches(call, { outcome: 'failed' })).toBe(false);
    expect(callMatches(paused, { outcome: 'failed' })).toBe(false);
    expect(callMatches(failed, { outcome: 'ok' })).toBe(false);
    expect(callMatches(call, { outcome: 'ok' })).toBe(true);
    expect(callMatches(refused, { outcome: 'ok' })).toBe(false);
    expect(callMatches(paused, { outcome: 'ok' })).toBe(false);
    expect(callMatches(refused, { outcome: 'refused' })).toBe(true);
    expect(callMatches(call, { outcome: 'refused' })).toBe(false);
    expect(callMatches(paused, { outcome: 'refused' })).toBe(false);
    expect(callMatches(paused, { outcome: 'all' })).toBe(true);
  });
});

describe('callMatches with a Time window', () => {
  const NOW = Date.UTC(2026, 10, 27, 12, 0, 0);
  const at = (msAgo: number) => new Date(NOW - msAgo).toISOString();

  it('keeps a call at or after the window start and drops an older one', () => {
    const filter = { outcome: 'all' as const, within: 'hour' as const };
    expect(callMatches(callRow({ ts: at(0) }), filter, NOW)).toBe(true);
    expect(callMatches(callRow({ ts: at(3_600_000) }), filter, NOW)).toBe(true);
    expect(callMatches(callRow({ ts: at(3_600_001) }), filter, NOW)).toBe(false);
  });

  it('puts no bound on a filter with no window', () => {
    expect(callMatches(callRow({ ts: '2000-01-01T00:00:00.000Z' }), { outcome: 'all' }, NOW)).toBe(true);
  });

  it('reads the clock when none is given', () => {
    expect(callMatches(callRow({ ts: new Date().toISOString() }), { outcome: 'all', within: 'hour' })).toBe(true);
    expect(callMatches(callRow({ ts: new Date(Date.now() - 2 * 3_600_000).toISOString() }), { outcome: 'all', within: 'hour' })).toBe(false);
  });
});

describe('withinWindow', () => {
  const NOW = Date.UTC(2026, 10, 27, 12, 0, 0);
  const at = (msAgo: number) => ({ ts: new Date(NOW - msAgo).toISOString() });

  it('drops the rows older than the window start, keeping the boundary and the order', () => {
    const rows = [at(0), at(1_800_000), at(3_600_000), at(3_600_001), at(9_000_000)];
    expect(withinWindow(rows, 'hour', NOW)).toEqual(rows.slice(0, 3));
  });

  it('answers the very array it was given when no row left, and for no window at all', () => {
    const rows = [at(0), at(60_000)];
    expect(withinWindow(rows, 'hour', NOW)).toBe(rows);
    expect(withinWindow(rows, undefined, NOW)).toBe(rows);
    expect(withinWindow([at(1e12)], undefined, NOW)).toHaveLength(1);
  });

  it('ages rows out as the clock moves', () => {
    const rows = [at(0), at(3_000_000)];
    expect(withinWindow(rows, 'hour', NOW)).toHaveLength(2);
    expect(withinWindow(rows, 'hour', NOW + 700_000)).toHaveLength(1);
    expect(withinWindow(rows, 'hour', NOW + 3_700_000)).toHaveLength(0);
  });

  it('answers an empty list as it is', () => {
    const rows: Array<{ ts: string }> = [];
    expect(withinWindow(rows, 'day', NOW)).toBe(rows);
  });
});

describe('inWindow', () => {
  it('is true with no window, and bounds a call by the window start', () => {
    const NOW = Date.UTC(2026, 10, 27, 12, 0, 0);
    expect(inWindow({ ts: '2000-01-01T00:00:00.000Z' }, undefined, NOW)).toBe(true);
    expect(inWindow({ ts: new Date(NOW - 3_600_000).toISOString() }, 'hour', NOW)).toBe(true);
    expect(inWindow({ ts: new Date(NOW - 3_600_001).toISOString() }, 'hour', NOW)).toBe(false);
  });
});

describe('callsQuery', () => {
  const NOW = Date.UTC(2026, 10, 27, 12, 0, 0);

  it('resolves the window to the time it starts at, and leaves it out when there is none', () => {
    expect(callsQuery({ outcome: 'ok', tool: 'find', within: 'day' }, NOW)).toEqual({ outcome: 'ok', tool: 'find', since: '2026-11-26T12:00:00.000Z' });
    expect(callsQuery({ outcome: 'all' }, NOW)).toEqual({ outcome: 'all' });
    expect(Object.hasOwn(callsQuery({ outcome: 'all' }, NOW), 'since')).toBe(false);
  });
});

describe('reachedConnections', () => {
  const reach = (over: Partial<AgentSessionReach>): AgentSessionReach => ({
    connectionId: 'c',
    connectionName: 'Shop (prod)',
    calls: 1,
    refused: 0,
    failed: 0,
    lastAt: '2026-11-27T10:00:00.000Z',
    lastProblem: null,
    ...over,
  });

  it('reads a Connection with a call that was neither refused nor failed as reached, whatever else went wrong on it', () => {
    expect(reachedConnections([reach({ connectionId: 'a', connectionName: 'Local', calls: 3, refused: 1, failed: 1, lastProblem: 'NOT_OPEN' })])).toEqual([
      { connectionId: 'a', label: 'Local', tone: 'ok' },
    ]);
    // The boundary: every counted call a problem is not reached.
    expect(reachedConnections([reach({ calls: 2, refused: 1, failed: 1, lastProblem: 'TIMEOUT' })])[0]!.tone).toBe('error');
  });

  it('reads one only refused in words and the warning tone, from its newest problem', () => {
    expect(reachedConnections([reach({ calls: 2, refused: 2, lastProblem: 'NOT_OPEN' })])).toEqual([
      { connectionId: 'c', label: 'Shop (prod) · refused, not open', tone: 'warn' },
    ]);
  });

  it('reads one only failed as failed and never as refused, in the error tone', () => {
    expect(reachedConnections([reach({ calls: 2, failed: 2, lastProblem: 'TIMEOUT' })])).toEqual([
      { connectionId: 'c', label: 'Shop (prod) · failed, timed out', tone: 'error' },
    ]);
    expect(reachedConnections([reach({ calls: 1, failed: 1, lastProblem: 'SOMETHING_NEW' })])).toEqual([
      { connectionId: 'c', label: 'Shop (prod) · failed, SOMETHING_NEW', tone: 'error' },
    ]);
  });

  it('reads one only asked about (no counted call, no problem) as asked to open', () => {
    expect(reachedConnections([reach({ connectionName: 'Archive', calls: 0, lastProblem: null })])).toEqual([
      { connectionId: 'c', label: 'Archive · asked to open', tone: 'warn' },
    ]);
  });

  it('names a nameless Connection and sorts by label', () => {
    expect(
      reachedConnections([
        reach({ connectionId: 'z', connectionName: 'Zeta' }),
        reach({ connectionId: 'c', connectionName: 'Archive', calls: 0 }),
        reach({ connectionId: 'n', connectionName: null }),
      ]),
    ).toEqual([
      { connectionId: 'c', label: 'Archive · asked to open', tone: 'warn' },
      { connectionId: 'n', label: 'Connection', tone: 'ok' },
      { connectionId: 'z', label: 'Zeta', tone: 'ok' },
    ]);
  });
});

describe('endReasonWords', () => {
  it('says why a session ended', () => {
    expect(endReasonWords('client-closed')).toBe('the client closed it');
    expect(endReasonWords('user-ended')).toBe('you ended it');
    expect(endReasonWords('token-revoked')).toBe('its token was revoked');
    expect(endReasonWords('access-off')).toBe('Agent Access was turned off');
    expect(endReasonWords('app-quit')).toBe("L'Atelier quit");
    expect(endReasonWords('unknown')).toBe('reason not known');
    expect(endReasonWords(null)).toBe('reason not known');
  });
});

describe('compareCallRows and insertCallRow', () => {
  const c = (id: string, ts: string) => ({ id, ts });

  it('orders newest first, then the id descending, by code unit', () => {
    const rows = [c('a', '2026-11-27T10:00:01.000Z'), c('B', '2026-11-27T10:00:02.000Z'), c('a', '2026-11-27T10:00:02.000Z'), c('z', '2026-11-27T10:00:00.000Z')];
    expect(rows.sort(compareCallRows)).toEqual([c('a', '2026-11-27T10:00:02.000Z'), c('B', '2026-11-27T10:00:02.000Z'), c('a', '2026-11-27T10:00:01.000Z'), c('z', '2026-11-27T10:00:00.000Z')]);
    expect(compareCallRows(c('a', 't'), c('a', 't'))).toBe(0);
  });

  it('places a row where a full sort would, wherever it belongs, and never changes the list it was given', () => {
    const base = [c('e', '5'), c('d', '4'), c('b', '2'), c('a', '1')];
    for (const row of [c('f', '6'), c('c', '3'), c('0', '0'), c('g', '3'), c('h', '5.5'), c('i', '2.0'), c('j', '1.5')]) {
      const before = [...base];
      const out = insertCallRow(base, row);
      expect(out).toEqual([...base, row].sort(compareCallRows));
      expect(base).toEqual(before);
    }
  });

  it('puts a row in an empty list, and leaves a list that already holds the row as it is', () => {
    expect(insertCallRow([], c('a', '1'))).toEqual([c('a', '1')]);
    const rows = [c('c', '3'), c('b', '2'), c('a', '1')];
    for (const row of rows) expect(insertCallRow(rows, row)).toBe(rows);
    // By id: the same call with another time is still the same call.
    expect(insertCallRow(rows, c('b', '2.5'))).toBe(rows);
    expect(insertCallRow(rows, c('a', '9'))).toBe(rows);
  });
});
