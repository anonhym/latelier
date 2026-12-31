import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { MongoClient } from 'mongodb';
import { MongoPool } from '../../electron/mongo/MongoPool';
import { QueryService } from '../../electron/mongo/QueryService';
import { DocumentService } from '../../electron/mongo/DocumentService';
import { RecentQueryService } from '../../electron/services/RecentQueryService';
import { RecentQueryRepo } from '../../electron/db/repositories/RecentQueryRepo';
import { SecretsVault } from '../../electron/secrets/SecretsVault';
import { createSafeStorageMock } from '../helpers/safeStorageMock';
import { createTempDb, createTempCipher, type TempDb } from '../helpers/db';
import { uriToHostPort, makeConnection, makeReader } from '../helpers/mongo';

// A one-member set has a primary and no secondary, so a read that carries the
// Connection's `secondary` preference finds no server, and one that reads the
// primary answers. That tells the two apart through the real driver.
describe('a count on a Connection whose read preference no member serves', () => {
  let replSet: MongoMemoryReplSet;
  let tmp: TempDb;
  let pool: MongoPool;
  let query: QueryService;
  let docs: DocumentService;

  const target = { connectionId: 'rs', dbName: 'read_preference', collection: 'things' };
  const filters = [
    ['an ordinary', '{"n":{"$gte":1}}'],
    ['a $where', '{"$where":"this.n >= 1"}'],
  ] as const;

  beforeAll(async () => {
    replSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    const seed = await MongoClient.connect(replSet.getUri());
    await seed.db(target.dbName).collection(target.collection).insertMany([{ n: 0 }, { n: 1 }, { n: 2 }]);
    await seed.close();

    tmp = createTempDb();
    const base = makeConnection('rs', uriToHostPort(replSet.getUri()));
    const connection = {
      ...base,
      advanced: { ...base.advanced, readPreference: 'secondary' as const, directConnection: false, serverSelectionTimeoutMs: 500 },
    };
    pool = new MongoPool({ repo: makeReader([connection]), vault: new SecretsVault(tmp.db, createSafeStorageMock()) });
    query = new QueryService(pool, new RecentQueryService(new RecentQueryRepo(tmp.db, createTempCipher())));
    docs = new DocumentService(pool);
  }, 90_000);

  afterAll(async () => {
    docs?.dispose();
    await pool?.disconnectAll();
    tmp?.cleanup();
    await replSet?.stop();
  }, 60_000);

  describe.each(filters)('with %s filter', (_label, filter) => {
    it('fails the query pane count, as find would', async () => {
      await expect(query.count({ ...target, filter })).rejects.toMatchObject({ code: 'NETWORK' });
    });

    it('answers the query pane count that asks for the primary itself', async () => {
      await expect(query.count({ ...target, filter, readPreference: 'primary' })).resolves.toEqual({ count: 2 });
    });

    it('still counts for the bulk delete and update confirms, on the primary', async () => {
      await expect(docs.confirmDeleteMany({ ...target, filterJson: filter })).resolves.toMatchObject({ count: 2 });
      await expect(docs.confirmUpdateMany({ ...target, filterJson: filter, updateJson: '{"$set":{"n":9}}' })).resolves.toMatchObject({ count: 2 });
    });
  });
});
