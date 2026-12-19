import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { Collection, type AggregateOptions, type Document } from 'mongodb';
import { MongoPool } from '../../electron/mongo/MongoPool';
import { MetaService } from '../../electron/mongo/MetaService';
import { SecretsVault } from '../../electron/secrets/SecretsVault';
import { createSafeStorageMock } from '../helpers/safeStorageMock';
import { createTempDb, type TempDb } from '../helpers/db';
import {
  getSharedMongoUri,
  uriToHostPort,
  makeConnection,
  makeReader,
} from '../helpers/mongo';

describe('meta:sampleSchema aggregation (recent + random reads)', () => {
  let hp: { host: string; port: number };
  let tmp: TempDb;
  let vault: SecretsVault;
  let pool: MongoPool;

  beforeAll(async () => {
    hp = uriToHostPort(getSharedMongoUri());
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    if (pool) await pool.disconnectAll();
    tmp?.cleanup();
  });

  function openPool(): MongoPool {
    tmp = createTempDb();
    vault = new SecretsVault(tmp.db, createSafeStorageMock());
    const conn = makeConnection('c1', hp, { defaultDb: 'schema_test' });
    pool = new MongoPool({ repo: makeReader([conn]), vault });
    return pool;
  }

  it('does not scan the whole collection to draw its sample', async () => {
    // $sample only takes the random-cursor path on WiredTiger, as the first
    // stage of its pipeline, on more than 100 documents, for a size under 5%
    // of them. A leading $facet hides it from that path and scans every document.
    const dbName = 'schema_test_scan';
    const count = 5000;
    const db = (await openPool().write('c1').client()).db(dbName);
    const status = await db.admin().command({ serverStatus: 1 });
    expect(status.storageEngine.name).toBe('wiredTiger');
    await db.dropDatabase();
    const coll = db.collection('big');
    await coll.insertMany(Array.from({ length: count }, (_, i) => ({ idx: i })));
    await db.command({ profile: 2 });
    try {
      const since = new Date();
      const { docs } = await new MetaService(pool).sampleSchema({
        connectionId: 'c1',
        dbName,
        collection: 'big',
        size: 20,
      });
      expect(docs).toHaveLength(20);
      const entries = await db
        .collection<{ op: string; docsExamined?: number }>('system.profile')
        .find({ ns: `${dbName}.big`, ts: { $gte: since }, op: { $in: ['command', 'getmore'] } })
        .toArray();
      expect(entries.length).toBeGreaterThan(0);
      const examined = entries.reduce((sum, e) => sum + (e.docsExamined ?? 0), 0);
      // The newest 20 through the _id index, and a random cursor that reads
      // next to nothing; a scan would examine all 5000.
      expect(examined).toBeLessThan(count / 10);
    } finally {
      await db.command({ profile: 0 });
    }
  });

  it('surfaces recently-inserted fields from the newest documents', async () => {
    const client = await openPool().write('c1').client();
    const coll = client.db('schema_test').collection('sample_recent');
    await coll.deleteMany({});
    // Old docs without `email`.
    await coll.insertMany(Array.from({ length: 300 }, (_, i) => ({ name: `p${i}`, age: i })));
    // New docs with `email`: the newest-first read returns these.
    await coll.insertMany(
      Array.from({ length: 20 }, (_, i) => ({
        name: `q${i}`,
        email: `q${i}@example.com`,
      })),
    );
    const { docs } = await new MetaService(pool).sampleSchema({
      connectionId: 'c1',
      dbName: 'schema_test',
      collection: 'sample_recent',
      size: 20,
    });
    // The two reads take turns, so at least the 10 newest are in.
    const withEmail = (docs as object[]).filter((d) => 'email' in d);
    expect(withEmail.length).toBeGreaterThanOrEqual(10);
  });

  it('answers an empty sample, not an error, when a sampled document cannot be encoded', async () => {
    const db = (await openPool().write('c1').client()).db('schema_test');
    await db.collection('sample_unencodable_base').deleteMany({});
    await db.collection('sample_unencodable_base').insertOne({ idx: 1 });
    await db.dropCollection('sample_unencodable').catch(() => undefined);
    // An ordinary field the EJSON serializer reads as a BSON type tag. The
    // driver refuses to send one as a key, so a view adds it on the server
    // with the name passed as a string.
    await db.createCollection('sample_unencodable', {
      viewOn: 'sample_unencodable_base',
      pipeline: [{ $replaceWith: { $setField: { field: '_bsontype', input: '$$ROOT', value: 'NotAType' } } }],
    });
    const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const { docs } = await new MetaService(pool, log).sampleSchema({
      connectionId: 'c1',
      dbName: 'schema_test',
      collection: 'sample_unencodable',
      size: 10,
    });
    expect(docs).toEqual([]);
    expect(log.warn).toHaveBeenCalledTimes(1);
  });

  describe('when one of the two reads fails', () => {
    async function seeded(collName: string) {
      const client = await openPool().write('c1').client();
      const coll = client.db('schema_test').collection(collName);
      await coll.deleteMany({});
      await coll.insertMany(Array.from({ length: 300 }, (_, i) => ({ idx: i })));
    }

    /** Make every aggregation whose first stage is `stage` fail. */
    function failPipelinesStartingWith(...stages: string[]) {
      const real = Collection.prototype.aggregate;
      return vi.spyOn(Collection.prototype, 'aggregate').mockImplementation(function (
        this: Collection,
        pipeline?: Document[],
        options?: AggregateOptions,
      ) {
        const first = Object.keys(pipeline?.[0] ?? {})[0];
        if (first && stages.includes(first)) {
          // An unknown stage: the server rejects the pipeline when the cursor runs.
          return real.call(this, [{ $notAStage: {} }], options);
        }
        return real.call(this, pipeline, options);
      } as typeof real);
    }

    function logger() {
      return { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    }

    function idx(docs: unknown[]): number[] {
      return (docs as Array<{ idx: { $numberInt: string } }>).map((d) => Number(d.idx.$numberInt));
    }

    it('keeps the newest documents when the random draw fails, and logs it', async () => {
      await seeded('sample_fail_random');
      failPipelinesStartingWith('$sample');
      const log = logger();
      const { docs } = await new MetaService(pool, log).sampleSchema({
        connectionId: 'c1',
        dbName: 'schema_test',
        collection: 'sample_fail_random',
        size: 10,
      });
      expect(idx(docs).sort((a, b) => a - b)).toEqual([290, 291, 292, 293, 294, 295, 296, 297, 298, 299]);
      expect(log.warn).toHaveBeenCalledTimes(1);
      expect(String(log.warn.mock.calls[0]![1])).toContain('random');
    });

    it('keeps the random draw when the newest-first read fails, and logs it', async () => {
      await seeded('sample_fail_recent');
      failPipelinesStartingWith('$sort');
      const log = logger();
      const { docs } = await new MetaService(pool, log).sampleSchema({
        connectionId: 'c1',
        dbName: 'schema_test',
        collection: 'sample_fail_recent',
        size: 10,
      });
      expect(docs).toHaveLength(10);
      // Ten draws from 300 all landing in the newest ten is a ~1e-20 chance.
      expect(idx(docs).some((i) => i < 290)).toBe(true);
      expect(log.warn).toHaveBeenCalledTimes(1);
      expect(String(log.warn.mock.calls[0]![1])).toContain('newest');
    });

    it('returns an empty sample when both reads fail', async () => {
      await seeded('sample_fail_both');
      failPipelinesStartingWith('$sample', '$sort');
      const log = logger();
      const { docs } = await new MetaService(pool, log).sampleSchema({
        connectionId: 'c1',
        dbName: 'schema_test',
        collection: 'sample_fail_both',
        size: 10,
      });
      expect(docs).toEqual([]);
      expect(log.warn).toHaveBeenCalledTimes(2);
    });
  });

  it('random branch draws across the whole collection, not just tail', async () => {
    tmp = createTempDb();
    vault = new SecretsVault(tmp.db, createSafeStorageMock());
    const conn = makeConnection('c1', hp, { defaultDb: 'schema_test' });
    pool = new MongoPool({ repo: makeReader([conn]), vault });

    const client = await pool.write('c1').client();
    const coll = client.db('schema_test').collection('sample_random');
    await coll.deleteMany({});
    // 200 docs, each tagged with its insertion index.
    await coll.insertMany(
      Array.from({ length: 200 }, (_, i) => ({ idx: i })),
    );

    const cursor = coll.aggregate([{ $sample: { size: 50 } }], { maxTimeMS: 3000 });
    const sampled = (await cursor.toArray()) as Array<{ idx: number }>;
    expect(sampled.length).toBe(50);
    const indices = sampled.map((d) => d.idx);
    // Statistical expectation — random sample of 50 out of 200 shouldn't
    // all cluster in the last quarter. This is loose on purpose but catches
    // a degenerate "sample degraded to natural order" regression.
    const inFirstHalf = indices.filter((i) => i < 100).length;
    expect(inFirstHalf).toBeGreaterThan(5);
  });
  describe('MetaService.sampleSchema', () => {
    async function sample(collName: string, count: number, size: number) {
      tmp = createTempDb();
      vault = new SecretsVault(tmp.db, createSafeStorageMock());
      const conn = makeConnection('c1', hp, { defaultDb: 'schema_test' });
      pool = new MongoPool({ repo: makeReader([conn]), vault });
      const client = await pool.write('c1').client();
      const coll = client.db('schema_test').collection(collName);
      await coll.deleteMany({});
      await coll.insertMany(Array.from({ length: count }, (_, i) => ({ idx: i })));
      const { docs } = await new MetaService(pool).sampleSchema({
        connectionId: 'c1',
        dbName: 'schema_test',
        collection: collName,
        size,
      });
      return docs as Array<{ _id: { $oid: string } }>;
    }

    it('lets the random draw contribute, not only the newest documents', async () => {
      const docs = (await sample('sample_random_mix', 300, 10)) as unknown as Array<{
        idx: { $numberInt: string };
      }>;
      const idxs = docs.map((d) => Number(d.idx.$numberInt));
      expect(docs).toHaveLength(10);
      // The 10 newest are idx 290..299; a random-only document is older.
      expect(idxs.some((i) => i < 290)).toBe(true);
      expect(idxs.some((i) => i >= 290)).toBe(true);
    });

    it('returns every document once when the collection is smaller than the size', async () => {
      const docs = await sample('sample_dedupe_under', 7, 10);
      expect(docs).toHaveLength(7);
      expect(new Set(docs.map((d) => d._id.$oid)).size).toBe(7);
    });

    it('does not collapse documents that have no _id', async () => {
      tmp = createTempDb();
      vault = new SecretsVault(tmp.db, createSafeStorageMock());
      const conn = makeConnection('c1', hp, { defaultDb: 'schema_test' });
      pool = new MongoPool({ repo: makeReader([conn]), vault });
      const db = (await pool.write('c1').client()).db('schema_test');
      const base = db.collection('sample_noid_base');
      await base.deleteMany({});
      await base.insertMany(Array.from({ length: 20 }, (_, i) => ({ idx: i })));
      await db.dropCollection('sample_noid_view').catch(() => undefined);
      await db.createCollection('sample_noid_view', {
        viewOn: 'sample_noid_base',
        pipeline: [{ $project: { _id: 0, idx: 1 } }],
      });
      const { docs } = await new MetaService(pool).sampleSchema({
        connectionId: 'c1',
        dbName: 'schema_test',
        collection: 'sample_noid_view',
        size: 10,
      });
      expect(docs).toHaveLength(10);
    });

    it('returns each document of a small collection once', async () => {
      const docs = await sample('sample_dedupe_small', 3, 100);
      expect(docs).toHaveLength(3);
      expect(new Set(docs.map((d) => d._id.$oid)).size).toBe(3);
    });

    it('caps a larger collection at the requested size with unique _ids', async () => {
      const docs = await sample('sample_dedupe_large', 300, 100);
      expect(docs).toHaveLength(100);
      expect(new Set(docs.map((d) => d._id.$oid)).size).toBe(100);
    });
  });
});
