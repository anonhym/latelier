import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { MongoClient } from 'mongodb';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import { createReadFixture, envelopeBody, type ReadFixture } from '../helpers/agentFixture';
import { metaOf, outsideEnvelope, textOf } from '../helpers/agentSocket';
import { startMongoMemoryServer } from '../helpers/startMongoMemoryServer';
import { catalogTiming, SEARCH_SCOPE_NOTE } from '../../electron/agent/catalogTools';

const NOT_OPEN =
  "NOT_OPEN: This Connection is not open. L'Atelier has asked the user to open it. Call list_connections to see when its state is \"available\", or ask the user to tell you when it is open.";
/** The asked text ends with the Connection's link (X32 §7). */
const notOpenFor = (connectionId: string) => `${NOT_OPEN} The user can open it from latelier://connection/${connectionId}.`;
const CANARY_NOTE = 'CANARY-NOTE-TEXT-keep-inside';
const CANARY_COLLECTION = 'canary_collection_keep_inside';

const USER = { reviewed: true, authorKind: 'user', authorTokenId: null, authorName: null } as const;

interface NoteView {
  text: string;
  unreviewed?: true;
}
interface RuleView {
  sourceCollection: string;
  sourceField: string;
  targetCollection: string;
  targetField: string;
  enabled: boolean;
}
interface DescribedDatabase {
  database: string;
  note: NoteView | null;
  collections: Array<{
    name: string;
    type: string;
    note: NoteView | null;
    estimatedCount: number | 'unknown' | null;
    references: { out: RuleView[]; in: RuleView[] };
  }>;
  totalCollections: number;
}
interface DescribedCollection {
  database: string;
  collection: string;
  note: NoteView | null;
  sample: { sampled: number; fields: Array<{ path: string; types: Record<string, number>; frequency: number; note?: NoteView }> };
  notedNotSeen: Array<{ path: string; note: NoteView }>;
  references: { out: RuleView[]; in: RuleView[] };
  indexes: Array<{ name: string }> | { unavailable: string };
  stats: Record<string, unknown> | { unavailable: string };
}
interface Match {
  kind: string;
  database: string;
  collection?: string;
  field?: string;
  matchedIn: string;
  note?: NoteView;
}

const body = <T>(result: unknown): T => JSON.parse(envelopeBody(textOf(result as never))) as T;

/**
 * describe_database, describe_collection and search_catalog against a real
 * server. The server is this file's own: it needs test commands for a
 * failpoint and WiredTiger for the random-cursor `$sample`.
 */
describe('Agent Catalog tools (X31 §5.1 to §5.3)', () => {
  let server: MongoMemoryServer;
  let admin: MongoClient;
  let f: ReadFixture;
  let manyDb: string;
  let caseDb: string;
  let tsDb: string;

  const own = () => ({ connectionId: f.connectionId });
  const target = (collection = '', field = '', dbName = f.dbName) => ({ dbName, collection, field });
  const note = (collection: string, field: string, text: string, dbName = f.dbName) => f.h.notes.write(own(), target(collection, field, dbName), text, USER);
  const rule = (sourceCollection: string, sourceField: string, targetCollection: string, enabled = true) =>
    f.h.refs.create({ owner: own(), sourceDb: f.dbName, sourceCollection, sourceField, targetDb: f.dbName, targetCollection, enabled });
  const agentCommands = () => f.m.commands.filter((c) => (c.command as { comment?: string }).comment === 'latelier-agent');
  const failpoint = (command: string, errorCode: number, mode: Record<string, number> = { times: 1 }) =>
    admin.db('admin').command({ configureFailPoint: 'failCommand', mode, data: { failCommands: [command], errorCode } });

  beforeAll(async () => {
    server = await startMongoMemoryServer({ instance: { storageEngine: 'wiredTiger', args: ['--setParameter', 'enableTestCommands=1'] } });
    admin = new MongoClient(server.getUri());
    await admin.connect();
    f = await createReadFixture({ mongoUri: server.getUri() });
    manyDb = `${f.dbName}_many`;
    caseDb = `${f.dbName}_case`;
    tsDb = `${f.dbName}_ts`;

    await f.db.collection('orders').insertMany(
      Array.from({ length: 12 }, (_, i) => ({ _id: i, amount: i * 10, customer_id: i % 3, items: [{ sku: `s${i}` }], secret: 'CANARY-DOC-VALUE' })) as never,
    );
    await f.db.collection('orders').createIndex({ amount: 1 }, { name: 'amount_1' });
    await f.db.collection('customers').insertMany([{ _id: 0, name: 'a' }, { _id: 1, name: 'b' }] as never);
    await f.db.collection('invoices').insertOne({ _id: 1, order_id: 1 } as never);
    await f.db.collection(CANARY_COLLECTION).insertOne({ _id: 1 } as never);
    await f.db.createCollection('orders_view', { viewOn: 'orders', pipeline: [{ $match: { amount: { $gt: 0 } } }] });
    await f.db.createCollection('empty');

    rule('orders', 'customer_id', 'customers');
    rule('invoices', 'order_id', 'orders');
    rule('orders', 'old_ref', 'archive', false);
    // Denied ends: an Agent never learns of these.
    f.h.refs.create({ owner: own(), sourceDb: f.dbName, sourceCollection: 'orders', sourceField: 'job', targetDb: f.dbName, targetCollection: 'system.jobs' });
    f.h.refs.create({ owner: own(), sourceDb: 'admin', sourceCollection: 'orders', sourceField: 'user', targetDb: f.dbName, targetCollection: 'orders' });

    note('', '', 'Shop data. Handle with care.');
    note('orders', '', 'One row per order placed.');
    note('orders', 'amount', 'Order total in cents.');
    note('orders', 'items.sku', 'Stock keeping unit of a line.');
    note('orders', 'legacy_flag', 'Removed in 2023, kept for old exports.');
    note('customers', '', 'People who bought something.');
    note(CANARY_COLLECTION, '', CANARY_NOTE);
    // Notes an Agent must never read: a denied database and a system collection.
    note('', '', 'ADMIN-NOTE-must-not-leave', 'admin');
    note('system.views', '', 'SYSTEM-NOTE-must-not-leave');
    // A Note an Agent saved without review.
    f.h.notes.write(own(), target('invoices', ''), 'Probably one per order.', {
      reviewed: false,
      authorKind: 'agent',
      authorTokenId: f.tokenId,
      authorName: 'Claude Code',
    });

    await admin.db(caseDb).createCollection('MixedCase');
    await admin.db(caseDb).createCollection('other');

    // A time-series collection, a view and a plain collection: neither of the first two may be scanned.
    await admin.db(tsDb).createCollection('series', { timeseries: { timeField: 't' } });
    await admin.db(tsDb).collection('series').insertMany([{ t: new Date(), m: 1 }, { t: new Date(), m: 2 }] as never);
    await admin.db(tsDb).collection('plain').insertMany([{ _id: 1, a: 1 }, { _id: 2, a: 2 }] as never);
    await admin.db(tsDb).createCollection('plain_view', { viewOn: 'plain', pipeline: [{ $match: {} }] });
    for (const [collection, text] of [['series', 'Readings from the sensor.'], ['plain_view', 'Everything in plain.']] as const) {
      f.h.notes.write(own(), target(collection, '', tsDb), text, USER);
    }
    f.h.refs.create({ owner: own(), sourceDb: tsDb, sourceCollection: 'plain_view', sourceField: 'a', targetDb: tsDb, targetCollection: 'plain' });

    // 205 collections in a database of its own, for the 200 and 50 cuts.
    for (let i = 0; i < 205; i += 1) await admin.db(manyDb).createCollection(`col_${String(i).padStart(3, '0')}`);
  }, 180_000);

  afterAll(async () => {
    await admin?.db(manyDb).dropDatabase();
    await admin?.db(caseDb).dropDatabase();
    await admin?.db(tsDb).dropDatabase();
    await f?.cleanup();
    await admin?.close();
    await server?.stop();
  });

  afterEach(async () => {
    catalogTiming.budgetMs = 10_000;
    f.m.commands.length = 0;
    await admin.db('admin').command({ configureFailPoint: 'failCommand', mode: 'off' });
  });

  describe('describe_database', () => {
    it('returns the Note, then each collection with its Note, count and references both ways', async () => {
      const r = await f.call('describe_database', { connectionId: f.connectionId, database: f.dbName });
      expect(r.isError).toBeUndefined();
      const d = body<DescribedDatabase>(r);
      expect(d.database).toBe(f.dbName);
      expect(d.note).toStrictEqual({ text: 'Shop data. Handle with care.' });
      expect(d.collections.map((c) => c.name)).toEqual([CANARY_COLLECTION, 'customers', 'empty', 'invoices', 'orders', 'orders_view']);
      expect(d.totalCollections).toBe(6);
      const byName = Object.fromEntries(d.collections.map((c) => [c.name, c]));
      expect(byName.orders).toMatchObject({ type: 'collection', note: { text: 'One row per order placed.' }, estimatedCount: 12 });
      expect(byName.customers).toMatchObject({ estimatedCount: 2, note: { text: 'People who bought something.' } });
      expect(byName.empty).toMatchObject({ estimatedCount: 0, note: null });
      expect(byName.orders_view).toMatchObject({ type: 'view', estimatedCount: null });
      expect(byName.orders!.references.out.map((x) => [x.sourceField, x.targetCollection, x.enabled])).toEqual([
        ['customer_id', 'customers', true],
        ['old_ref', 'archive', false],
      ]);
      expect(byName.orders!.references.in.map((x) => [x.sourceCollection, x.sourceField])).toEqual([['invoices', 'order_id']]);
      expect(byName.customers!.references.in.map((x) => x.sourceCollection)).toEqual(['orders']);
      expect(byName.invoices!.references.out.map((x) => x.targetCollection)).toEqual(['orders']);
      expect(metaOf(r)).toMatchObject({ count: 6, truncated: false, appliedLimits: [] });
    });

    it('samples nothing and lists no index: one listCollections and one count per non-view collection', async () => {
      await f.call('describe_database', { connectionId: f.connectionId, database: f.dbName });
      const names = agentCommands().map((c) => c.name);
      expect(names.filter((n) => n === 'listCollections')).toHaveLength(1);
      expect(names.filter((n) => n === 'count')).toHaveLength(5);
      for (const forbidden of ['aggregate', 'find', 'listIndexes', 'distinct']) expect(names, forbidden).not.toContain(forbidden);
    });

    it('never returns a Note on a denied database or a system collection, and refuses a denied target', async () => {
      const r = await f.call('describe_database', { connectionId: f.connectionId, database: f.dbName });
      expect(textOf(r)).not.toContain('ADMIN-NOTE');
      expect(textOf(r)).not.toContain('SYSTEM-NOTE');
      expect(textOf(r)).not.toContain('system.jobs');
      for (const database of ['admin', 'LOCAL', 'config']) {
        expect(textOf(await f.call('describe_database', { connectionId: f.connectionId, database }))).toMatch(/^NAMESPACE_DENIED: /);
      }
    });

    it('marks a Note an Agent saved unreviewed, with no author', async () => {
      const d = body<DescribedDatabase>(await f.call('describe_database', { connectionId: f.connectionId, database: f.dbName }));
      const invoices = d.collections.find((c) => c.name === 'invoices')!;
      expect(invoices.note).toStrictEqual({ text: 'Probably one per order.', unreviewed: true });
      expect(JSON.stringify(d)).not.toMatch(/Claude Code|authorKind|authorName|authorTokenId/);
      expect(JSON.stringify(d)).not.toContain(f.tokenId);
    });

    it('narrows with nameContains, ignoring case', async () => {
      const d = body<DescribedDatabase>(await f.call('describe_database', { connectionId: f.connectionId, database: f.dbName, nameContains: 'ORDER' }));
      expect(d.collections.map((c) => c.name)).toEqual(['orders', 'orders_view']);
      expect(d.totalCollections).toBe(2);
    });

    it('matches nameContains against a name written with capitals', async () => {
      const d = body<DescribedDatabase>(await f.call('describe_database', { connectionId: f.connectionId, database: caseDb, nameContains: 'mixedc' }));
      expect(d.collections.map((c) => c.name)).toEqual(['MixedCase']);
    });

    it('says an empty answer is empty', async () => {
      const r = await f.call('describe_database', { connectionId: f.connectionId, database: f.dbName, nameContains: 'zzz-no-such' });
      expect(body<DescribedDatabase>(r).collections).toEqual([]);
      expect(outsideEnvelope(textOf(r))).toContain('This database has no collections');
    });

    it('stops at 200 collections, says so with the total, and says to narrow with nameContains', async () => {
      const r = await f.call('describe_database', { connectionId: f.connectionId, database: manyDb });
      const d = body<DescribedDatabase>(r);
      expect(d.collections).toHaveLength(200);
      expect(d.collections[0]!.name).toBe('col_000');
      expect(d.collections.at(-1)!.name).toBe('col_199');
      expect(d.totalCollections).toBe(205);
      expect(metaOf(r)).toMatchObject({ count: 200, truncated: true, appliedLimits: ['limit'] });
      expect(outsideEnvelope(textOf(r))).toContain('Showing 200 of 205 collections; narrow with nameContains.');
      const narrowed = body<DescribedDatabase>(await f.call('describe_database', { connectionId: f.connectionId, database: manyDb, nameContains: 'COL_20' }));
      expect(narrowed.collections.map((c) => c.name)).toEqual(['col_200', 'col_201', 'col_202', 'col_203', 'col_204']);
    });

    it('reads every count unknown when the call\u2019s time is already spent, and still succeeds', async () => {
      catalogTiming.budgetMs = 0;
      const r = await f.call('describe_database', { connectionId: f.connectionId, database: f.dbName });
      expect(r.isError).toBeUndefined();
      const d = body<DescribedDatabase>(r);
      expect(d.collections.filter((c) => c.type !== 'view').map((c) => c.estimatedCount)).toEqual(Array(5).fill('unknown'));
      expect(d.collections.find((c) => c.type === 'view')!.estimatedCount).toBeNull();
      expect(outsideEnvelope(textOf(r))).toContain("5 counts read unknown: the call's time ran out.");
      expect(agentCommands().map((c) => c.name)).not.toContain('count');
    });

    it('reads a count that hit the server\u2019s time limit as ran out of time', async () => {
      await failpoint('count', 50);
      const r = await f.call('describe_database', { connectionId: f.connectionId, database: f.dbName });
      expect(outsideEnvelope(textOf(r))).toContain("1 count read unknown: the call's time ran out.");
      expect(outsideEnvelope(textOf(r))).not.toContain('could not answer');
    });

    it('reads a count a time-series collection would scan as unknown, tries none, and says so', async () => {
      const r = await f.call('describe_database', { connectionId: f.connectionId, database: tsDb });
      const d = body<DescribedDatabase>(r);
      const byName = Object.fromEntries(d.collections.map((c) => [c.name, c]));
      expect(byName.series).toMatchObject({ type: 'timeseries', estimatedCount: 'unknown', note: { text: 'Readings from the sensor.' } });
      expect(byName.plain).toMatchObject({ estimatedCount: 2 });
      expect(byName.plain_view).toMatchObject({ type: 'view', estimatedCount: null });
      expect(outsideEnvelope(textOf(r))).toContain('1 time-series collection read unknown');
      const counted = agentCommands().filter((c) => c.name === 'count').map((c) => (c.command as { count?: string }).count);
      expect(counted).toEqual(['plain']);
    });

    it('starts the count budget once the lease is held, not when the call arrived', async () => {
      // A clock that reads late exactly when the Agent client has opened: the wait for admission is spent before the counts begin.
      const late = await createReadFixture({ connect: true, mongoUri: server.getUri() });
      try {
        await late.db.collection('c').insertOne({ _id: 1 } as never);
        expect(late.m.agentClients.opened).toBe(0);
        const real = catalogTiming.now;
        catalogTiming.now = () => (late.m.agentClients.opened === 0 ? 0 : 100_000);
        try {
          const r = await late.call('describe_database', { connectionId: late.connectionId, database: late.dbName });
          expect(body<DescribedDatabase>(r).collections[0]!.estimatedCount).toBe(1);
        } finally {
          catalogTiming.now = real;
        }
      } finally {
        await late.cleanup();
      }
    });

    it('keeps the whole answer within 64 KiB, the database name and its Note included', async () => {
      const ids: string[] = [];
      for (let i = 0; i < 200; i += 1) ids.push(f.h.notes.write(own(), target(`col_${String(i).padStart(3, '0')}`, '', manyDb), `${i % 10}`.repeat(400), USER).id);
      try {
        // The Note of the database moves the edge of the budget: whatever its length, the whole body stays under it.
        for (const length of [1, 120, 240, 360, 500]) {
          const dbNote = f.h.notes.write(own(), target('', '', manyDb), 'n'.repeat(length), USER);
          ids.push(dbNote.id);
          const r = await f.call('describe_database', { connectionId: f.connectionId, database: manyDb });
          expect(Buffer.byteLength(envelopeBody(textOf(r))), `Note of ${length}`).toBeLessThanOrEqual(65_536);
          expect(metaOf(r).appliedLimits, `Note of ${length}`).toContain('bytes');
        }
      } finally {
        for (const id of new Set(ids)) f.h.notes.delete(id);
      }
    });

    it('reads a count the server could not answer as unknown and says how many', async () => {
      await failpoint('count', 13);
      const r = await f.call('describe_database', { connectionId: f.connectionId, database: f.dbName });
      expect(r.isError).toBeUndefined();
      const counts = body<DescribedDatabase>(r).collections.filter((c) => c.type !== 'view').map((c) => c.estimatedCount);
      expect(counts.filter((c) => c === 'unknown')).toHaveLength(1);
      expect(counts.filter((c) => typeof c === 'number')).toHaveLength(4);
      expect(outsideEnvelope(textOf(r))).toContain('1 count read unknown: the server could not answer.');
    });
  });

  describe('describe_collection', () => {
    const call = (extra: Record<string, unknown> = {}) =>
      f.call('describe_collection', { connectionId: f.connectionId, database: f.dbName, collection: 'orders', ...extra });

    it('returns the Note, the sampled fields with their Notes, the Notes not seen, references, indexes and sizes, in that order', async () => {
      const r = await call();
      expect(r.isError).toBeUndefined();
      const text = envelopeBody(textOf(r));
      const order = ['"database"', '"collection"', '"note"', '"sample"', '"notedNotSeen"', '"references"', '"indexes"', '"stats"'].map((k) => text.indexOf(k));
      expect(order.every((at, i) => at >= 0 && (i === 0 || at > order[i - 1]!))).toBe(true);
      const d = JSON.parse(text) as DescribedCollection;
      expect(d.note).toStrictEqual({ text: 'One row per order placed.' });
      expect(d.sample.sampled).toBe(12);
      const field = (path: string) => d.sample.fields.find((x) => x.path === path)!;
      expect(field('amount')).toMatchObject({ types: { int: 12 }, frequency: 1, note: { text: 'Order total in cents.' } });
      expect(field('items.[].sku').note).toStrictEqual({ text: 'Stock keeping unit of a line.' });
      expect(field('customer_id').note).toBeUndefined();
      expect(d.notedNotSeen).toStrictEqual([{ path: 'legacy_flag', note: { text: 'Removed in 2023, kept for old exports.' } }]);
      expect(d.references.out.map((x) => x.sourceField)).toEqual(['customer_id', 'old_ref']);
      expect(d.references.in.map((x) => x.sourceCollection)).toEqual(['invoices']);
      expect((d.indexes as Array<{ name: string }>).map((i) => i.name)).toEqual(['_id_', 'amount_1']);
      expect(d.stats).toMatchObject({ count: 12 });
      expect(Object.keys((d.stats as { indexSizes: object }).indexSizes).sort()).toEqual(['_id_', 'amount_1']);
      expect(textOf(r)).not.toContain('CANARY-DOC-VALUE');
      expect(metaOf(r)).toMatchObject({ truncated: false, appliedLimits: [] });
      expect(outsideEnvelope(textOf(r))).toContain('1 Note name a field this sample did not hold (notedNotSeen).');
    });

    it('counts the documents sampled for the log and the fields for the footer', async () => {
      const r = await call();
      const d = body<DescribedCollection>(r);
      expect(metaOf(r).count).toBe(d.sample.fields.length);
      expect(f.rows().at(-1)).toMatchObject({ tool: 'describe_collection', outcome: 'ok', doc_count: 12, database: f.dbName, collection: 'orders' });
    });

    it('takes sampleSize, at most 200', async () => {
      expect(body<DescribedCollection>(await call({ sampleSize: 5 })).sample.sampled).toBe(5);
      expect(textOf(await call({ sampleSize: 201 }))).toMatch(/^INVALID_INPUT: /);
    });

    it('leaves an index read that fails as unavailable and keeps the rest', async () => {
      await failpoint('listIndexes', 13);
      const r = await call();
      expect(r.isError).toBeUndefined();
      const d = body<DescribedCollection>(r);
      expect(d.indexes).toStrictEqual({ unavailable: 'DB_ERROR' });
      expect(d.sample.sampled).toBe(12);
      expect(d.stats).toMatchObject({ count: 12 });
      expect(d.note).toStrictEqual({ text: 'One row per order placed.' });
    });

    it('leaves a size read that fails as unavailable and keeps the rest', async () => {
      // The sample is the first aggregate and the sizes the second: let one through, then fail until the test ends.
      await failpoint('aggregate', 50, { skip: 1 });
      const d = body<DescribedCollection>(await call());
      expect(d.stats).toStrictEqual({ unavailable: 'TIMEOUT' });
      expect(Array.isArray(d.indexes)).toBe(true);
      expect(d.sample.sampled).toBe(12);
    });

    it('fails the call when the sample fails', async () => {
      await failpoint('aggregate', 13);
      const r = await call();
      expect(r.isError).toBe(true);
      expect(textOf(r)).toMatch(/^DB_ERROR: /);
      expect(f.rows().at(-1)).toMatchObject({ tool: 'describe_collection', outcome: 'DB_ERROR' });
    });

    it('answers a collection that does not exist as empty, with the note, and an empty indexes and stats', async () => {
      const r = await call({ collection: 'no_such_collection' });
      expect(r.isError).toBeUndefined();
      const d = body<DescribedCollection>(r);
      expect(d.sample).toStrictEqual({ sampled: 0, fields: [] });
      expect(d.indexes).toStrictEqual([]);
      expect(d.stats).toStrictEqual({});
      expect(outsideEnvelope(textOf(r))).toContain('No collection named this exists in this database');
    });

    it.each([
      ['a view', 'plain_view', 'Everything in plain.'],
      ['a time-series collection', 'series', 'Readings from the sensor.'],
    ])('does not sample %s, and says so, with the rest as usual', async (_label, collection, noteText) => {
      const r = await call({ database: tsDb, collection });
      expect(r.isError).toBeUndefined();
      const d = body<DescribedCollection>(r);
      expect(d.sample).toStrictEqual({ sampled: 0, fields: [] });
      expect(d.note).toStrictEqual({ text: noteText });
      expect(outsideEnvelope(textOf(r))).toContain('Fields are not sampled for a view or a time-series collection.');
      expect(outsideEnvelope(textOf(r))).not.toContain('Fields inferred');
      expect(agentCommands().filter((c) => c.name === 'aggregate' && JSON.stringify(c.command).includes('$sample'))).toEqual([]);
      expect(f.rows().at(-1)).toMatchObject({ tool: 'describe_collection', outcome: 'ok', doc_count: 0 });
    });

    it('returns a view\u2019s references and its Notes, and reads the missing parts as unavailable', async () => {
      const d = body<DescribedCollection>(await call({ database: tsDb, collection: 'plain_view' }));
      expect(d.references.out.map((x) => x.sourceField)).toEqual(['a']);
      expect(d.indexes).toHaveProperty('unavailable');
    });

    it('refuses a denied target', async () => {
      for (const args of [{ database: 'admin' }, { collection: 'system.views' }]) {
        expect(textOf(await call(args))).toMatch(/^NAMESPACE_DENIED: /);
      }
    });

    // $sample takes the random-cursor path only below 5% of the collection, so 4,001 documents is the
    // smallest size at which a sample of 200 still must not read the collection.
    it.each([
      ['big20k', 20_000, 20],
      ['edge4001', 4_001, 200],
    ])('never examines the collection to sample it: a random cursor, not a scan, on %s (%i documents, sample %i)', async (name, size, sampleSize) => {
      const big = f.db.collection(name);
      for (let from = 0; from < size; from += 5_000) {
        const n = Math.min(5_000, size - from);
        await big.insertMany(Array.from({ length: n }, (_, i) => ({ _id: from + i, n: from + i, tag: `t${i % 7}` })) as never);
      }
      await f.db.command({ profile: 2 });
      try {
        const r = await call({ collection: name, sampleSize });
        expect(body<DescribedCollection>(r).sample.sampled).toBe(sampleSize);
      } finally {
        await f.db.command({ profile: 0 });
      }
      const profile = await f.db
        .collection('system.profile')
        .find({ ns: `${f.dbName}.${name}`, 'command.pipeline.0.$sample': { $exists: true } })
        .toArray();
      expect(profile.length).toBeGreaterThan(0);
      for (const entry of profile) {
        expect(entry.docsExamined ?? 0, JSON.stringify(entry.planSummary)).toBeLessThanOrEqual(sampleSize);
        expect(String(entry.planSummary ?? '')).not.toContain('COLLSCAN');
      }
    });
  });

  describe('search_catalog', () => {
    const search = (query: string, extra: Record<string, unknown> = {}) =>
      f.call('search_catalog', { connectionId: f.connectionId, query, ...extra });

    it('finds a collection by name and returns its Note', async () => {
      const r = await search('customers', { database: f.dbName });
      const matches = body<Match[]>(r);
      expect(matches).toContainEqual({ kind: 'collection', database: f.dbName, collection: 'customers', matchedIn: 'name', note: { text: 'People who bought something.' } });
      expect(metaOf(r)).toMatchObject({ count: matches.length, truncated: false });
    });

    it('finds a database by name, searching every visible database when none is given', async () => {
      const matches = body<Match[]>(await search(f.dbName.slice(-8)));
      expect(matches.map((m) => [m.kind, m.database, m.matchedIn])).toContainEqual(['database', f.dbName, 'name']);
    });

    it('finds Notes by their text, on a database, a collection and a field', async () => {
      const matches = body<Match[]>(await search('cents', { database: f.dbName }));
      expect(matches).toStrictEqual([
        { kind: 'field', database: f.dbName, collection: 'orders', field: 'amount', matchedIn: 'note', note: { text: 'Order total in cents.' } },
      ]);
      const unseen = body<Match[]>(await search('removed in 2023', { database: f.dbName }));
      expect(unseen).toHaveLength(1);
      expect(unseen[0]).toMatchObject({ kind: 'field', field: 'legacy_flag', matchedIn: 'note' });
      const db = body<Match[]>(await search('handle with care', { database: f.dbName }));
      expect(db).toStrictEqual([{ kind: 'database', database: f.dbName, matchedIn: 'note', note: { text: 'Shop data. Handle with care.' } }]);
    });

    it('finds a field by a Reference Rule', async () => {
      const matches = body<Match[]>(await search('order_id', { database: f.dbName }));
      expect(matches).toStrictEqual([{ kind: 'field', database: f.dbName, collection: 'invoices', field: 'order_id', matchedIn: 'reference' }]);
    });

    it('makes no sample: it lists names and reads no document, and says what it does not search', async () => {
      const r = await search('orders', { database: f.dbName });
      const names = agentCommands().map((c) => c.name);
      for (const forbidden of ['aggregate', 'find', 'count', 'listIndexes', 'distinct']) expect(names, forbidden).not.toContain(forbidden);
      expect(outsideEnvelope(textOf(r))).toContain(SEARCH_SCOPE_NOTE);
      expect(SEARCH_SCOPE_NOTE).toBe('Only names, Notes and Reference Rules are searched. A field nobody noted is not found here; use describe_collection.');
    });

    it('stops at 50 matches, says so with the total, and the log counts what it returned', async () => {
      const r = await search('col_', { database: manyDb });
      const matches = body<Match[]>(r);
      expect(matches).toHaveLength(50);
      expect(matches[0]!.collection).toBe('col_000');
      expect(metaOf(r)).toMatchObject({ count: 50, truncated: true, appliedLimits: ['limit'] });
      expect(outsideEnvelope(textOf(r))).toContain('Showing 50 of 205 matches.');
      expect(outsideEnvelope(textOf(r))).toContain(SEARCH_SCOPE_NOTE);
    });

    it('never returns a Note or a name from a denied namespace', async () => {
      for (const query of ['ADMIN-NOTE', 'SYSTEM-NOTE', 'system.jobs', 'system.views']) {
        const r = await search(query);
        expect(body<Match[]>(r), query).toEqual([]);
        expect(textOf(r), query).not.toContain('must-not-leave');
      }
      expect(textOf(await search('anything', { database: 'admin' }))).toMatch(/^NAMESPACE_DENIED: /);
    });

    it('still searches Notes and rules when the call has no time left to list collections, and says so', async () => {
      catalogTiming.budgetMs = 0;
      const r = await search('cents', { database: f.dbName });
      expect(r.isError).toBeUndefined();
      expect(body<Match[]>(r)).toHaveLength(1);
      expect(outsideEnvelope(textOf(r))).toContain('Collection names of 1 database could not be read in time or at all');
      expect(agentCommands().map((c) => c.name)).not.toContain('listCollections');
    });

    it('does not fail the call when one database cannot be listed', async () => {
      await failpoint('listCollections', 13);
      const r = await search('cents', { database: f.dbName });
      expect(r.isError).toBeUndefined();
      expect(body<Match[]>(r)).toHaveLength(1);
      expect(outsideEnvelope(textOf(r))).toContain('Collection names of 1 database could not be read in time or at all');
    });

    it('finds a Collection Note\u2019s collection by its name when nobody listed it', async () => {
      const matches = body<Match[]>(await search(CANARY_COLLECTION.slice(0, 12), { database: 'nonexistent_db_for_search' }));
      expect(matches).toEqual([]);
      const named = body<Match[]>(await search('Readings', { database: tsDb }));
      expect(named.map((m) => [m.kind, m.collection, m.matchedIn])).toEqual([['collection', 'series', 'note']]);
    });

    it('refuses a query under 2 characters and one over 100', async () => {
      expect(textOf(await search('a'))).toMatch(/^INVALID_INPUT: /);
      expect(textOf(await search('a'.repeat(101)))).toMatch(/^INVALID_INPUT: /);
    });
  });

  describe('every tool', () => {
    it('keeps every Note and every name inside the untrusted-data envelope', async () => {
      const calls: Array<[string, Record<string, unknown>]> = [
        ['describe_database', { connectionId: f.connectionId, database: f.dbName }],
        ['describe_collection', { connectionId: f.connectionId, database: f.dbName, collection: CANARY_COLLECTION }],
        ['search_catalog', { connectionId: f.connectionId, query: 'canary', database: f.dbName }],
      ];
      for (const [tool, args] of calls) {
        const r = await f.call(tool, args);
        expect(r.isError, tool).toBeUndefined();
        expect(textOf(r), tool).toContain(CANARY_NOTE);
        const outside = outsideEnvelope(textOf(r));
        // No Note of the Connection, whatever its level, is spoken in the app's own words.
        for (const n of f.h.notes.effective(f.connectionId)) expect(outside, `${tool}: ${n.text}`).not.toContain(n.text);
        expect(outside, tool).not.toContain(CANARY_NOTE);
        expect(outside, tool).not.toContain(CANARY_COLLECTION);
        expect(outside, tool).not.toContain(f.dbName);
      }
    });

    it('writes one Agent Read Log row per call, refused calls included', async () => {
      const before = f.rows().length;
      const listed = body<DescribedDatabase>(await f.call('describe_database', { connectionId: f.connectionId, database: f.dbName }));
      await f.call('describe_collection', { connectionId: f.connectionId, database: f.dbName, collection: 'orders' });
      await f.call('search_catalog', { connectionId: f.connectionId, query: 'orders' });
      await f.call('describe_database', { connectionId: f.connectionId, database: 'admin' });
      const added = f.rows().slice(before);
      expect(added.map((r) => [r.tool, r.outcome])).toEqual([
        ['describe_database', 'ok'],
        ['describe_collection', 'ok'],
        ['search_catalog', 'ok'],
        ['describe_database', 'NAMESPACE_DENIED'],
      ]);
      expect(added[0]).toMatchObject({ connection_id: f.connectionId, database: f.dbName, doc_count: listed.collections.length });
    });

    it('answers a Connection no one shared as NOT_SHARED', async () => {
      const r = await f.call('describe_database', { connectionId: '2b1f6a3e-6f0e-4c1e-9b7a-0d6f7b5e9a11', database: f.dbName });
      expect(textOf(r)).toMatch(/^NOT_SHARED: /);
    });
  });

  describe('on a shared Connection that is closed', () => {
    let closed: ReadFixture;

    beforeAll(async () => {
      closed = await createReadFixture({ connect: false, mongoUri: server.getUri() });
    });

    afterAll(async () => {
      await closed.cleanup();
    });

    it('refuses NOT_OPEN, never connects it, and writes no Note or rule read past the gate', async () => {
      const statuses: string[] = [];
      const listener = (rt: { id: string; status: string }) => {
        if (rt.id === closed.connectionId) statuses.push(rt.status);
      };
      closed.m.pool.on('status', listener);
      try {
        for (const [tool, args] of [
          ['describe_database', { connectionId: closed.connectionId, database: closed.dbName }],
          ['describe_collection', { connectionId: closed.connectionId, database: closed.dbName, collection: 'orders' }],
          ['search_catalog', { connectionId: closed.connectionId, query: 'orders' }],
        ] as const) {
          expect(textOf(await closed.call(tool, args)), tool).toBe(notOpenFor(closed.connectionId));
        }
      } finally {
        closed.m.pool.off('status', listener);
      }
      expect(statuses).toEqual([]);
      expect(closed.m.pool.status(closed.connectionId).status).toBe('disconnected');
      expect(closed.rows().map((r) => r.outcome)).toEqual(['NOT_OPEN', 'NOT_OPEN', 'NOT_OPEN']);
    });
  });
});
