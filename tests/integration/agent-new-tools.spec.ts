import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { MongoClient } from 'mongodb';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import { createReadFixture, envelopeBody, type ReadFixture } from '../helpers/agentFixture';
import { metaOf, outsideEnvelope, textOf } from '../helpers/agentSocket';
import { uriToHostPort } from '../helpers/mongo';
import { startMongoMemoryServer } from '../helpers/startMongoMemoryServer';
import { COLL_STATS_PIPELINE } from '../../electron/agent/collectionStats';
import { pickBuildInfo, readTopology, topologyKind } from '../../electron/agent/serverInfo';

const LEAK = 'LEAK-CANARY-keep-out';

const body = <T>(result: unknown): T => JSON.parse(envelopeBody(textOf(result as never))) as T;
const sorted = (values: unknown[]): unknown[] => [...values].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));

const DISTINCT_TIMEOUT =
  'TIMEOUT: Stopped after 10 s (maxTimeMS). Narrow the filter, add a limit, or call explain_find or explain_aggregate to check for a COLLSCAN; list_indexes shows the indexes a query can use.';

/**
 * distinct, server_info and collection_stats against a real server. The server
 * is this file's own, started with test commands, so a failpoint can make one
 * command fail without touching any other file.
 */
describe('Agent tools: distinct, server_info and collection_stats', () => {
  let server: MongoMemoryServer;
  let admin: MongoClient;
  let f: ReadFixture;

  beforeAll(async () => {
    server = await startMongoMemoryServer({ instance: { args: ['--setParameter', 'enableTestCommands=1'] } });
    admin = new MongoClient(server.getUri());
    await admin.connect();
    f = await createReadFixture({ mongoUri: server.getUri() });
    await f.db.collection('items').insertMany(
      Array.from({ length: 50 }, (_, i) => ({
        _id: i + 1,
        n: i + 1,
        kind: ['a', 'b', 'c'][i % 3],
        tags: i % 2 === 0 ? ['x', 'y'] : ['y', 'z'],
        at: new Date(Date.UTC(2024, 0, 1 + (i % 2))),
        nested: { city: i % 2 === 0 ? 'Oslo' : 'Lima' },
        secret: LEAK,
      })) as never,
    );
    await f.db.collection('items').createIndex({ n: 1 }, { name: 'n_1' });
    await f.db.collection('items').createIndex({ kind: 1 }, { name: '__proto__' });
    await f.db.collection('wide').insertMany(Array.from({ length: 120 }, (_, i) => ({ _id: i, v: `value-${i}` })) as never);
    await f.db.collection('big').insertMany(Array.from({ length: 30 }, (_, i) => ({ _id: i, v: `${i}`.padEnd(20_000, 'x') })) as never);
    // One value over the whole 64 KiB budget between two small ones.
    await f.db.collection('huge').insertMany([
      { _id: 1, v: 'a-small' },
      { _id: 2, v: 'h'.repeat(70_000) },
      { _id: 3, v: 'z-small' },
    ] as never);
    await f.db.createCollection('empty');
    await f.db.createCollection('items_view', { viewOn: 'items', pipeline: [{ $match: { kind: 'a' } }] });
    await f.db.createCollection('series', { timeseries: { timeField: 't' } });
    await f.db.collection('series').insertOne({ t: new Date(), m: 1 } as never);
  }, 120_000);

  afterAll(async () => {
    await f?.cleanup();
    await admin?.close();
    await server?.stop();
  });

  afterEach(async () => {
    f.m.commands.length = 0;
    f.m.hold.release();
    await admin.db('admin').command({ configureFailPoint: 'failCommand', mode: 'off' });
  });

  const failpoint = (command: string, errorCode: number) =>
    admin.db('admin').command({ configureFailPoint: 'failCommand', mode: { times: 1 }, data: { failCommands: [command], errorCode } });

  const agentCommands = () => f.m.commands.filter((c) => c.command.comment === 'latelier-agent');

  describe('distinct', () => {
    it('lists the distinct values of a scalar field, as Relaxed EJSON in the envelope', async () => {
      const r = await f.call('distinct', { ...f.on('items'), field: 'kind' });
      expect(r.isError).toBeUndefined();
      expect(sorted(body<string[]>(r))).toEqual(['a', 'b', 'c']);
      expect(metaOf(r)).toMatchObject({ count: 3, truncated: false, appliedLimits: [] });
      expect(outsideEnvelope(textOf(r))).not.toContain('Stopped at');
      expect(outsideEnvelope(textOf(r))).not.toContain(f.dbName);
    });

    it('flattens an array field, as the server documents', async () => {
      const r = await f.call('distinct', { ...f.on('items'), field: 'tags' });
      expect(sorted(body<string[]>(r))).toEqual(['x', 'y', 'z']);
    });

    it('reads a nested path, and keeps dates as $date', async () => {
      expect(sorted(body<string[]>(await f.call('distinct', { ...f.on('items'), field: 'nested.city' })))).toEqual(['Lima', 'Oslo']);
      const dates = body<Array<{ $date: string }>>(await f.call('distinct', { ...f.on('items'), field: 'at' }));
      expect(sorted(dates.map((d) => d.$date))).toEqual(['2024-01-01T00:00:00Z', '2024-01-02T00:00:00Z']);
    });

    it('applies the filter, read as Extended JSON', async () => {
      const r = await f.call('distinct', { ...f.on('items'), field: 'nested.city', filter: { kind: 'a', at: { $date: '2024-01-01T00:00:00Z' } } });
      expect(body<string[]>(r)).toEqual(['Oslo']);
    });

    it('stops at the limit, says so, and says more exist', async () => {
      const r = await f.call('distinct', { ...f.on('wide'), field: 'v' });
      expect(body<string[]>(r)).toHaveLength(100);
      expect(metaOf(r)).toMatchObject({ count: 100, truncated: true, appliedLimits: ['limit'] });
      expect(outsideEnvelope(textOf(r))).toContain('Stopped at the limit of 100, so more exist.');
      expect(f.rows().at(-1)).toMatchObject({ tool: 'distinct', outcome: 'ok', doc_count: 100, truncated: 1 });
    });

    it('takes a limit of its own, up to 1000, and sends nothing past it', async () => {
      const five = await f.call('distinct', { ...f.on('wide'), field: 'v', limit: 5 });
      expect(body<string[]>(five)).toHaveLength(5);
      expect(outsideEnvelope(textOf(five))).toContain('Stopped at the limit of 5, so more exist.');
      const all = await f.call('distinct', { ...f.on('wide'), field: 'v', limit: 1_000 });
      expect(body<string[]>(all)).toHaveLength(120);
      expect(metaOf(all)).toMatchObject({ truncated: false, appliedLimits: [] });
      expect(textOf(await f.call('distinct', { ...f.on('wide'), field: 'v', limit: 1_001 }))).toMatch(/^INVALID_INPUT: limit: is too large\. A number at most 1000 is accepted\.$/);
    });

    it('does not call a list that has exactly the limit cut', async () => {
      const r = await f.call('distinct', { ...f.on('items'), field: 'kind', limit: 3 });
      expect(metaOf(r)).toMatchObject({ count: 3, truncated: false, appliedLimits: [] });
    });

    it('stops at the 64 KiB budget and says so', async () => {
      const r = await f.call('distinct', { ...f.on('big'), field: 'v', limit: 1_000 });
      const meta = metaOf(r);
      expect(meta.truncated).toBe(true);
      expect(meta.appliedLimits).toEqual(['bytes']);
      expect(meta.count).toBeLessThan(30);
      expect(outsideEnvelope(textOf(r))).toContain('Stopped at the 64 KiB size limit.');
      expect(outsideEnvelope(textOf(r))).not.toContain('maxKiB');
      expect(Buffer.byteLength(envelopeBody(textOf(r)))).toBeLessThanOrEqual(65_536);
    });

    it('says a value over 64 KiB was replaced by a stub, not that reading stopped at the size limit', async () => {
      const r = await f.call('distinct', { ...f.on('huge'), field: 'v' });
      expect(r.isError).toBeUndefined();
      const values = body<Array<string | { _latelierOmitted: { bytes: number } }>>(r);
      expect(values).toHaveLength(3);
      expect(sorted(values.map((v) => (typeof v === 'string' ? v : 'stub')))).toEqual(['a-small', 'stub', 'z-small']);
      expect(metaOf(r)).toMatchObject({ count: 3, truncated: true, appliedLimits: ['bytes'] });
      const note = outsideEnvelope(textOf(r));
      expect(note).toContain('1 value over 64 KiB was replaced by a stub (_latelierOmitted).');
      expect(note).not.toContain('Stopped at');
    });

    it('sends the server command with the app-written options, and no more', async () => {
      await f.call('distinct', { ...f.on('items'), field: 'kind', filter: { n: { $gt: 3 } } });
      expect(agentCommands().map((c) => c.name)).toEqual(['distinct']);
      expect(agentCommands()[0]!.command).toMatchObject({
        distinct: 'items',
        key: 'kind',
        query: { n: { $gt: 3 } },
        comment: 'latelier-agent',
        maxTimeMS: 10_000,
      });
    });

    it('writes one row, counting the values returned, and none of its text names the data', async () => {
      const before = f.rows().length;
      await f.call('distinct', { ...f.on('items'), field: 'kind' });
      expect(f.rows()).toHaveLength(before + 1);
      expect(f.rows().at(-1)).toMatchObject({
        tool: 'distinct',
        outcome: 'ok',
        doc_count: 3,
        connection_id: f.connectionId,
        database: f.dbName,
        collection: 'items',
      });
    });

    it('never returns another field of a document', async () => {
      const r = await f.call('distinct', { ...f.on('items'), field: 'kind' });
      expect(textOf(r)).not.toContain(LEAK);
    });

    const refusals: Array<[string, Record<string, unknown>, string, RegExp]> = [
      ['$where in the filter', { field: 'kind', filter: { $where: 'true' } }, 'JS_NOT_ALLOWED', /^JS_NOT_ALLOWED: \$where runs JavaScript on the server and is not allowed\. Use \$expr instead\.$/],
      ['$function inside $expr', { field: 'kind', filter: { $expr: { $function: { body: 'return true', args: [], lang: 'js' } } } }, 'JS_NOT_ALLOWED', /^JS_NOT_ALLOWED: /],
      ['a field that starts with $', { field: '$kind' }, 'INVALID_INPUT', /^INVALID_INPUT: field: must not have a path segment that starts with \$\. A dotted path of 1 to 256 characters, with no empty segment and none that starts with \$, is accepted\.$/],
      ['a path segment that starts with $', { field: 'nested.$city' }, 'INVALID_INPUT', /^INVALID_INPUT: field: must not have a path segment that starts with \$\. A dotted path of 1 to 256 characters, with no empty segment and none that starts with \$, is accepted\.$/],
      ['an empty segment between dots', { field: 'a..b' }, 'INVALID_INPUT', /^INVALID_INPUT: field: must not have an empty path segment\. A dotted path of 1 to 256 characters, with no empty segment and none that starts with \$, is accepted\.$/],
      ['a leading dot', { field: '.b' }, 'INVALID_INPUT', /^INVALID_INPUT: field: must not have an empty path segment\. A dotted path of 1 to 256 characters, with no empty segment and none that starts with \$, is accepted\.$/],
      ['a trailing dot', { field: 'a.' }, 'INVALID_INPUT', /^INVALID_INPUT: field: must not have an empty path segment\. A dotted path of 1 to 256 characters, with no empty segment and none that starts with \$, is accepted\.$/],
      ['a lone dot', { field: '.' }, 'INVALID_INPUT', /^INVALID_INPUT: field: must not have an empty path segment\. A dotted path of 1 to 256 characters, with no empty segment and none that starts with \$, is accepted\.$/],
      ['a null character in the field', { field: 'a\u0000b' }, 'INVALID_INPUT', /^INVALID_INPUT: field: must not contain a null character\. A dotted path of 1 to 256 characters, with no empty segment and none that starts with \$, is accepted\.$/],
      ['an empty field', { field: '' }, 'INVALID_INPUT', /^INVALID_INPUT: field: is too short\. A string of at least 1 character is accepted\.$/],
      ['a field over 256 characters', { field: 'f'.repeat(257) }, 'INVALID_INPUT', /^INVALID_INPUT: field: is too long\. A string of at most 256 characters is accepted\.$/],
      ['a missing field', {}, 'INVALID_INPUT', /^INVALID_INPUT: field: is required\. A string is accepted\.$/],
      ['an unknown option', { field: 'kind', hint: 1 }, 'INVALID_INPUT', /^INVALID_INPUT: input: has the unknown field hint\. The fields accepted are: connectionId, database, collection, field, filter, limit\.$/],
      ['a filter that is not valid Extended JSON', { field: 'kind', filter: { d: { $date: { $numberLong: 'zzz' } } } }, 'INVALID_INPUT', /^INVALID_INPUT: filter: is not valid Extended JSON\. An Extended JSON object such as \{"_id": \{"\$oid": "\.\.\."\}\} is accepted\.$/],
      ['a filter over 16 KiB', { field: 'kind', filter: { k: 'x'.repeat(17_000) } }, 'INVALID_INPUT', /^INVALID_INPUT: filter: is larger than 16 KiB\. At most 16 KiB of Extended JSON is accepted\.$/],
      ['the admin database', { field: 'kind', database: 'admin' }, 'NAMESPACE_DENIED', /^NAMESPACE_DENIED: /],
      ['the local database', { field: 'kind', database: 'local' }, 'NAMESPACE_DENIED', /^NAMESPACE_DENIED: /],
      ['the config database', { field: 'kind', database: 'config' }, 'NAMESPACE_DENIED', /^NAMESPACE_DENIED: /],
      ['a system collection', { field: 'kind', collection: 'system.views' }, 'NAMESPACE_DENIED', /^NAMESPACE_DENIED: /],
    ];

    it.each(refusals)('refuses %s, logs it and sends nothing to the server', async (_label, extra, code, text) => {
      const before = f.rows().length;
      const r = await f.call('distinct', { ...f.on('items'), ...extra });
      expect(r.isError).toBe(true);
      expect(r.structuredContent).toBeUndefined();
      expect(textOf(r)).toMatch(text);
      expect(f.rows()).toHaveLength(before + 1);
      expect(f.rows().at(-1)).toMatchObject({ tool: 'distinct', outcome: code, doc_count: 0 });
      expect(agentCommands()).toEqual([]);
    });

    it('does not echo a field or a value the Agent sent in a refusal', async () => {
      const r = await f.call('distinct', { ...f.on('items'), field: '$TOP-SECRET-VALUE' });
      expect(textOf(r)).not.toContain('TOP-SECRET-VALUE');
      const bad = await f.call('distinct', { ...f.on('items'), field: 'kind', filter: { d: { $oid: 'TOP-SECRET-VALUE' } } });
      expect(bad.isError).toBe(true);
      expect(textOf(bad)).not.toContain('TOP-SECRET-VALUE');
    });

    it('is ok and empty, with the missing-collection note, for a collection that does not exist, without naming it', async () => {
      const r = await f.call('distinct', { ...f.on('no_such_collection_quux'), field: 'kind' });
      expect(r.isError).toBeUndefined();
      expect(body<unknown[]>(r)).toEqual([]);
      expect(outsideEnvelope(textOf(r))).toContain(
        'No collection named this exists in this database; list_collections shows those that do.',
      );
      expect(textOf(r)).not.toContain('quux');
      expect(f.rows().at(-1)).toMatchObject({ tool: 'distinct', outcome: 'ok', doc_count: 0 });
    });

    it('adds no missing-collection note when the collection exists and the field has no values', async () => {
      const r = await f.call('distinct', { ...f.on('items'), field: 'no_such_field' });
      expect(body<unknown[]>(r)).toEqual([]);
      expect(textOf(r)).not.toContain('No collection named this exists');
      const empty = await f.call('distinct', { ...f.on('empty'), field: 'kind' });
      expect(textOf(empty)).not.toContain('No collection named this exists');
    });

    it('reads a view like a collection', async () => {
      expect(sorted(body<string[]>(await f.call('distinct', { ...f.on('items_view'), field: 'kind' })))).toEqual(['a']);
    });

    it('maps a server error to DB_ERROR with its code and hint, and none of its message', async () => {
      const r = await f.call('distinct', { ...f.on('items'), field: 'kind', filter: { kind: { $notAnOperator: LEAK } } });
      expect(r.isError).toBe(true);
      // The Agent sent `$notAnOperator` itself, so it is named; the value it sent, and the server's own message, are not.
      expect(textOf(r)).toBe(
        "DB_ERROR: The database rejected the operation. (server code 2 BadValue) Unknown operator $notAnOperator. Hint: The server rejected the query's syntax: check operator names and value types.",
      );
      expect(textOf(r)).not.toContain(LEAK);
      expect(f.rows().at(-1)).toMatchObject({ tool: 'distinct', outcome: 'DB_ERROR', doc_count: 0 });
    });

    it('says a timeout is a timeout', async () => {
      await failpoint('distinct', 50);
      const r = await f.call('distinct', { ...f.on('items'), field: 'kind' });
      expect(textOf(r)).toBe(DISTINCT_TIMEOUT);
      expect(f.rows().at(-1)).toMatchObject({ tool: 'distinct', outcome: 'TIMEOUT' });
    });
  });

  describe('server_info', () => {
    it('returns exactly the version, the git version, the storage engines and the topology', async () => {
      const real = await f.db.admin().command({ buildInfo: 1 });
      const r = await f.call('server_info', { connectionId: f.connectionId });
      expect(r.isError).toBeUndefined();
      const info = body<Record<string, unknown>>(r);
      expect(Object.keys(info)).toEqual(['version', 'gitVersion', 'storageEngines', 'topology']);
      expect(info).toEqual({
        version: real.version,
        gitVersion: real.gitVersion,
        storageEngines: real.storageEngines,
        topology: 'standalone',
      });
      expect(metaOf(r)).toMatchObject({ count: 1, truncated: false, appliedLimits: [] });
    });

    it('names no host, port, set member, URI or user, in the text or the row', async () => {
      const { host, port } = uriToHostPort(server.getUri());
      const r = await f.call('server_info', { connectionId: f.connectionId });
      const text = textOf(r);
      expect(text).not.toContain(host);
      expect(text).not.toContain('localhost');
      expect(text).not.toContain(`:${port}`);
      expect(text).not.toMatch(new RegExp(`\\b${port}\\b`));
      expect(text).not.toContain('mongodb://');
      expect(text).not.toContain(f.dbName);
      expect(JSON.stringify(f.rows().at(-1))).not.toContain(String(port));
    });

    it('sends buildInfo and nothing else, with a comment and a time limit', async () => {
      await f.call('server_info', { connectionId: f.connectionId });
      expect(agentCommands().map((c) => c.name)).toEqual(['buildInfo']);
      expect(agentCommands()[0]!.command).toMatchObject({ comment: 'latelier-agent', maxTimeMS: 10_000 });
      expect(f.m.commands.map((c) => c.name)).not.toContain('hello');
      expect(f.m.commands.map((c) => c.name)).not.toContain('getParameter');
    });

    it('reads the standalone topology off the real driver client, which the accessor has no type for', async () => {
      const client = await f.m.pool.openAgentClient(f.connectionId);
      try {
        await client.db('admin').command({ ping: 1 });
        expect(readTopology(client)).toEqual({ type: 'Single', serverTypes: ['Standalone'] });
        expect(topologyKind(readTopology(client))).toBe('standalone');
      } finally {
        await client.close();
      }
    });

    it('writes one row naming the Connection and no database', async () => {
      const before = f.rows().length;
      await f.call('server_info', { connectionId: f.connectionId });
      expect(f.rows()).toHaveLength(before + 1);
      expect(f.rows().at(-1)).toMatchObject({
        tool: 'server_info',
        outcome: 'ok',
        doc_count: 1,
        connection_id: f.connectionId,
        database: null,
        collection: null,
      });
    });

    it('takes a Connection id and nothing else', async () => {
      expect(textOf(await f.call('server_info', { connectionId: f.connectionId, database: f.dbName }))).toBe(
        'INVALID_INPUT: input: has the unknown field database. The fields accepted are: connectionId.',
      );
      expect(textOf(await f.call('server_info', { connectionId: 'prod' }))).toBe(
        'INVALID_INPUT: connectionId: is not a Connection id. A Connection id from list_connections is accepted.',
      );
      expect(agentCommands()).toEqual([]);
    });

    it('maps a server error to DB_ERROR with its code and hint', async () => {
      await failpoint('buildInfo', 13);
      const r = await f.call('server_info', { connectionId: f.connectionId });
      expect(r.isError).toBe(true);
      expect(textOf(r)).toBe(
        "DB_ERROR: The database rejected the operation. (server code 13 Unauthorized) Hint: The Connection's database user lacks permission on this namespace.",
      );
      expect(f.rows().at(-1)).toMatchObject({ tool: 'server_info', outcome: 'DB_ERROR', doc_count: 0 });
    });

    it('says a timeout is a timeout', async () => {
      await failpoint('buildInfo', 50);
      expect(textOf(await f.call('server_info', { connectionId: f.connectionId }))).toBe(DISTINCT_TIMEOUT);
    });
  });

  describe('collection_stats', () => {
    interface Stats {
      count?: number;
      size?: number;
      avgObjSize?: number;
      storageSize?: number;
      nindexes?: number;
      totalIndexSize?: number;
      indexSizes: Record<string, number>;
    }

    it('returns the documented figures, equal to what the server reports', async () => {
      const [real] = await f.db.collection('items').aggregate([{ $collStats: { storageStats: {} } }]).toArray();
      const r = await f.call('collection_stats', f.on('items'));
      expect(r.isError).toBeUndefined();
      const stats = body<Stats>(r);
      expect(Object.keys(stats).sort((a, b) => a.localeCompare(b))).toEqual(
        ['avgObjSize', 'count', 'indexSizes', 'nindexes', 'size', 'storageSize', 'totalIndexSize'],
      );
      const st = real!.storageStats as Record<string, number>;
      expect(stats).toMatchObject({ count: 50, size: st.size, nindexes: 3, avgObjSize: Math.round(st.size! / 50) });
      expect(stats.storageSize).toBeGreaterThan(0);
      expect(stats.totalIndexSize).toBeGreaterThan(0);
      expect(metaOf(r)).toMatchObject({ count: 1, truncated: false, appliedLimits: [] });
    });

    it('lists each index by name with its size, keeping an index named __proto__ as a name', async () => {
      const stats = body<Stats>(await f.call('collection_stats', f.on('items')));
      expect(Object.keys(stats.indexSizes)).toEqual(['__proto__', '_id_', 'n_1']);
      for (const bytes of Object.values(stats.indexSizes)) expect(bytes).toBeGreaterThan(0);
    });

    it('returns nothing else from the server’s reply', async () => {
      const r = await f.call('collection_stats', f.on('items'));
      const text = textOf(r);
      for (const leaked of ['"ns"', 'host', 'localTime', 'wiredTiger', 'indexDetails', 'capped', 'freeStorageSize', 'scaleFactor', 'indexBuilds', 'numOrphanDocs', 'totalSize']) {
        expect(text, leaked).not.toContain(leaked);
      }
      expect(text).not.toContain(LEAK);
      expect(outsideEnvelope(textOf(r))).not.toContain(f.dbName);
    });

    it('runs the app-built $collStats through the agent client, with a comment and a time limit', async () => {
      await f.call('collection_stats', f.on('items'));
      expect(agentCommands().map((c) => c.name)).toEqual(['aggregate']);
      expect(agentCommands()[0]!.command).toMatchObject({
        aggregate: 'items',
        pipeline: [{ $collStats: { storageStats: {} } }],
        comment: 'latelier-agent',
        maxTimeMS: 10_000,
      });
      expect(agentCommands()[0]!.command.allowDiskUse).toBe(false);
    });

    it('says 0 documents and an average of 0 for an empty collection that exists, with no missing note', async () => {
      const r = await f.call('collection_stats', f.on('empty'));
      expect(body<Stats>(r)).toMatchObject({ count: 0, size: 0, avgObjSize: 0, nindexes: 1 });
      expect(textOf(r)).not.toContain('No collection named this exists');
      expect(f.rows().at(-1)).toMatchObject({ tool: 'collection_stats', outcome: 'ok', doc_count: 1 });
    });

    it('leaves out the count of a time-series collection, which the server does not report, rather than saying 0', async () => {
      const r = await f.call('collection_stats', f.on('series'));
      expect(r.isError).toBeUndefined();
      const stats = body<Stats>(r);
      expect(stats).not.toHaveProperty('count');
      expect(stats).not.toHaveProperty('avgObjSize');
      expect(stats.storageSize).toBeGreaterThanOrEqual(0);
    });

    it('is ok and empty, with the missing-collection note, for a collection that does not exist, without naming it', async () => {
      const r = await f.call('collection_stats', f.on('no_such_collection_quux'));
      expect(r.isError).toBeUndefined();
      expect(body<unknown>(r)).toEqual({});
      expect(outsideEnvelope(textOf(r))).toContain('No collection named this exists in this database; list_collections shows those that do.');
      expect(textOf(r)).not.toContain('quux');
      expect(metaOf(r)).toMatchObject({ count: 0 });
      expect(f.rows().at(-1)).toMatchObject({ tool: 'collection_stats', outcome: 'ok', doc_count: 0 });
    });

    it('is the same for a database that does not exist', async () => {
      const r = await f.call('collection_stats', { connectionId: f.connectionId, database: `${f.dbName}_none`, collection: 'x' });
      expect(r.isError).toBeUndefined();
      expect(textOf(r)).toContain('No collection named this exists in this database');
    });

    it('answers a view with the server’s code 166 and its hint', async () => {
      const r = await f.call('collection_stats', f.on('items_view'));
      expect(r.isError).toBe(true);
      expect(textOf(r)).toBe(
        'DB_ERROR: The database rejected the operation. (server code 166 CommandNotSupportedOnView) Hint: This is a view, and this operation does not apply to views.',
      );
      expect(f.rows().at(-1)).toMatchObject({ tool: 'collection_stats', outcome: 'DB_ERROR', doc_count: 0 });
    });

    it.each([
      ['a denied database', { database: 'local' }],
      ['the admin database', { database: 'admin' }],
      ['the config database', { database: 'config' }],
      ['a system collection', { collection: 'system.views' }],
    ])('refuses %s, logs it and sends nothing to the server', async (_label, extra) => {
      const before = f.rows().length;
      const r = await f.call('collection_stats', { ...f.on('items'), ...extra });
      expect(textOf(r)).toMatch(/^NAMESPACE_DENIED: /);
      expect(f.rows()).toHaveLength(before + 1);
      expect(f.rows().at(-1)).toMatchObject({ tool: 'collection_stats', outcome: 'NAMESPACE_DENIED', doc_count: 0 });
      expect(agentCommands()).toEqual([]);
    });

    it('takes the target and nothing else', async () => {
      expect(textOf(await f.call('collection_stats', { ...f.on('items'), filter: {} }))).toBe(
        'INVALID_INPUT: input: has the unknown field filter. The fields accepted are: connectionId, database, collection.',
      );
      expect(agentCommands()).toEqual([]);
    });

    it('maps a failed read to DB_ERROR with its code, and a timeout to TIMEOUT', async () => {
      await failpoint('aggregate', 13);
      const denied = await f.call('collection_stats', f.on('items'));
      expect(textOf(denied)).toBe(
        "DB_ERROR: The database rejected the operation. (server code 13 Unauthorized) Hint: The Connection's database user lacks permission on this namespace.",
      );
      await failpoint('aggregate', 50);
      expect(textOf(await f.call('collection_stats', f.on('items')))).toBe(DISTINCT_TIMEOUT);
      expect(f.rows().slice(-2).map((x) => x.outcome)).toEqual(['DB_ERROR', 'TIMEOUT']);
    });

    it('still refuses an Agent’s own $collStats, and now points at collection_stats', async () => {
      const r = await f.call('aggregate', { ...f.on('items'), pipeline: [{ $collStats: { storageStats: {} } }] });
      expect(r.isError).toBe(true);
      expect(textOf(r)).toMatch(
        /^STAGE_NOT_ALLOWED: The pipeline stage \$collStats is not allowed\. Use count for a document count, collection_stats for sizes and indexes, or collection_schema for the shape\. Allowed stages: /,
      );
      expect(f.rows().at(-1)).toMatchObject({ tool: 'aggregate', outcome: 'STAGE_NOT_ALLOWED' });
      expect(agentCommands()).toEqual([]);
    });
  });

  describe('the gates every tool passes', () => {
    const calls = (fx: ReadFixture): Array<[string, Record<string, unknown>]> => [
      ['distinct', { ...fx.on('items'), field: 'kind' }],
      ['server_info', { connectionId: fx.connectionId }],
      ['collection_stats', fx.on('items')],
    ];

    it('answers NOT_SHARED for a Connection that is not shared, and reads nothing', async () => {
      const other = await createReadFixture({ shared: false });
      try {
        for (const [tool, args] of calls(other)) expect(textOf(await other.call(tool, args)), tool).toMatch(/^NOT_SHARED: /);
        expect(other.rows().map((x) => [x.tool, x.outcome])).toEqual(calls(other).map(([tool]) => [tool, 'NOT_SHARED']));
        expect(other.m.agentClients.opened).toBe(0);
      } finally {
        await other.cleanup();
      }
    });

    it('answers NOT_OPEN for a Dormant Connection, and never connects it', async () => {
      const dormant = await createReadFixture({ connect: false });
      try {
        const connect = vi.spyOn(dormant.m.pool, 'connect');
        for (const [tool, args] of calls(dormant)) expect(textOf(await dormant.call(tool, args)), tool).toMatch(/^NOT_OPEN: /);
        expect(connect).not.toHaveBeenCalled();
        expect(dormant.rows().map((x) => [x.tool, x.outcome])).toEqual(calls(dormant).map(([tool]) => [tool, 'NOT_OPEN']));
      } finally {
        await dormant.cleanup();
      }
    });

    it('takes a concurrency slot: two parked and sixteen waiting leave the nineteenth call BUSY', async () => {
      f.m.hold.arm('after');
      const calls = [
        () => f.call('distinct', { ...f.on('items'), field: 'kind' }),
        () => f.call('server_info', { connectionId: f.connectionId }),
        () => f.call('collection_stats', f.on('items')),
      ];
      const eighteen = Array.from({ length: 18 }, (_, i) => calls[i % calls.length]!());
      await f.m.hold.waitEntered(2);
      // The socket reads the messages in order and each reaches the gate within a few ticks.
      await new Promise((resolve) => setTimeout(resolve, 300));
      const nineteenth = await f.call('server_info', { connectionId: f.connectionId });
      expect(textOf(nineteenth)).toMatch(/^BUSY: /);
      f.m.hold.release();
      const replies = await Promise.all(eighteen);
      expect(replies.every((r) => r.isError === undefined)).toBe(true);
      expect(f.rows().filter((x) => x.outcome === 'BUSY')).toHaveLength(1);
    });

    describe('revocation mid-call', () => {
      const cancelled = async (tool: string, args: (fx: ReadFixture) => Record<string, unknown>, mode: 'before' | 'after') => {
        const fx = await createReadFixture();
        try {
          await fx.db.collection('items').insertMany([{ _id: 1, kind: LEAK }] as never);
          fx.m.hold.arm(mode);
          const pending = fx.call(tool, args(fx));
          await fx.m.hold.waitEntered(1);
          fx.h.svc.setShared(fx.connectionId, false);
          fx.m.hold.release();
          const r = await pending;
          expect(r.isError, tool).toBe(true);
          expect(textOf(r)).toMatch(/^CANCELLED: /);
          expect(JSON.stringify(r)).not.toContain(LEAK);
          expect(JSON.stringify(r)).not.toContain(fx.dbName);
          await vi.waitFor(() => expect(fx.rows()).toHaveLength(1));
          expect(fx.rows()[0]).toMatchObject({ tool, outcome: 'CANCELLED', doc_count: 0 });
        } finally {
          await fx.cleanup();
        }
      };

      it.each(['before', 'after'] as const)('cancels distinct held %s the driver answers', (mode) =>
        cancelled('distinct', (fx) => ({ ...fx.on('items'), field: 'kind' }), mode),
      );
      it.each(['before', 'after'] as const)('cancels server_info held %s the driver answers', (mode) =>
        cancelled('server_info', (fx) => ({ connectionId: fx.connectionId }), mode),
      );
      it.each(['before', 'after'] as const)('cancels collection_stats held %s the driver answers', (mode) =>
        cancelled('collection_stats', (fx) => fx.on('items'), mode),
      );
    });
  });
});

/** A user who holds only the `read` role, which §3.3 recommends: the tools' own commands must run for it. */
describe('the read role is enough for the three tools', () => {
  let server: MongoMemoryServer;
  let root: MongoClient;
  let reader: MongoClient;

  beforeAll(async () => {
    server = await startMongoMemoryServer({ auth: { enable: true, customRootName: 'root', customRootPwd: 'rootpw' } });
    const base = server.getUri();
    root = new MongoClient(`${base.replace('mongodb://', 'mongodb://root:rootpw@')}?authSource=admin`);
    await root.connect();
    await root.db('shop').collection('items').insertMany([{ _id: 1, kind: 'a' }, { _id: 2, kind: 'b' }] as never);
    await root.db('shop').command({ createUser: 'ro', pwd: 'pw', roles: [{ role: 'read', db: 'shop' }] });
    reader = new MongoClient(`${base.replace('mongodb://', 'mongodb://ro:pw@')}?authSource=shop`);
    await reader.connect();
  }, 120_000);

  afterAll(async () => {
    await reader?.close();
    await root?.close();
    await server?.stop();
  });

  it('runs the app-built $collStats', async () => {
    const replies = await reader.db('shop').collection('items').aggregate([...COLL_STATS_PIPELINE] as never, { maxTimeMS: 10_000, comment: 'latelier-agent', allowDiskUse: false }).toArray();
    expect(replies).toHaveLength(1);
    expect((replies[0] as { storageStats: { count: number } }).storageStats.count).toBe(2);
  });

  it('runs the distinct command', async () => {
    const reply = await reader.db('shop').command({ distinct: 'items', key: 'kind', query: {}, maxTimeMS: 10_000, comment: 'latelier-agent' });
    expect([...(reply.values as string[])].sort((a, b) => a.localeCompare(b))).toEqual(['a', 'b']);
  });

  it('runs buildInfo, and the driver reports the topology', async () => {
    const reply = await reader.db('admin').command({ buildInfo: 1, maxTimeMS: 10_000, comment: 'latelier-agent' });
    expect(pickBuildInfo(reply).version).toBe(reply.version);
    expect(topologyKind(readTopology(reader))).toBe('standalone');
  });

  it('is refused getParameter, which is why server_info does not read the feature compatibility version', async () => {
    await expect(reader.db('admin').command({ getParameter: 1, featureCompatibilityVersion: 1 })).rejects.toMatchObject({ code: 13 });
  });
});
