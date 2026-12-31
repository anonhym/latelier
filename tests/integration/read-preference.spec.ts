import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { MongoClient, type Document } from 'mongodb';
import { MongoPool } from '../../electron/mongo/MongoPool';
import { QueryService } from '../../electron/mongo/QueryService';
import { DocumentService } from '../../electron/mongo/DocumentService';
import { runDistinct } from '../../electron/agent/readOps';
import type { AgentGate } from '../../electron/agent/AgentGate';
import type { ToolContext } from '../../electron/agent/tools';
import { RecentQueryService } from '../../electron/services/RecentQueryService';
import { RecentQueryRepo } from '../../electron/db/repositories/RecentQueryRepo';
import { SecretsVault } from '../../electron/secrets/SecretsVault';
import { createSafeStorageMock } from '../helpers/safeStorageMock';
import { createTempDb, createTempCipher, type TempDb } from '../helpers/db';
import { uriToHostPort, makeConnection, makeReader } from '../helpers/mongo';
import { retryPortInUse } from '../helpers/startMongoMemoryServer';

// Two members, each profiling its own reads: which profile holds a command says
// which member the real driver sent it to.
describe('which member a count or distinct reads on a Connection set to secondary', () => {
  let replSet: MongoMemoryReplSet;
  let tmp: TempDb;
  let pool: MongoPool;
  let query: QueryService;
  let docs: DocumentService;
  let primary: MongoClient;
  let secondary: MongoClient;

  const target = { connectionId: 'rs', dbName: 'read_preference', collection: 'things' };
  const filters = [
    ['an ordinary', '{"n":{"$gte":1}}'],
    ['a $where', '{"$where":"this.n >= 1"}'],
  ] as const;

  let before = { primary: 0, secondary: 0 };

  /** The reads of the collection each member has profiled so far. */
  async function profiled(): Promise<{ primary: number; secondary: number }> {
    const count = (client: MongoClient) =>
      client
        .db(target.dbName)
        .collection<Document>('system.profile')
        .countDocuments({
          $or: [{ 'command.count': target.collection }, { 'command.aggregate': target.collection }, { 'command.distinct': target.collection }],
        });
    return { primary: await count(primary), secondary: await count(secondary) };
  }

  /** The reads each member has served since the test began. A secondary refuses to drop its profile, hence the difference. */
  async function served(): Promise<{ primary: number; secondary: number }> {
    const now = await profiled();
    return { primary: now.primary - before.primary, secondary: now.secondary - before.secondary };
  }

  beforeAll(async () => {
    // The second member neither votes nor stands for election, so the primary
    // cannot change under the test.
    replSet = await retryPortInUse(() =>
      MongoMemoryReplSet.create({
        replSet: { count: 2 },
        instanceOpts: [{}, { replicaMemberConfig: { priority: 0, votes: 0 } }],
      }),
    );
    const hosts = replSet.servers.map((s) => uriToHostPort(s.getUri()));
    const members = await Promise.all(
      hosts.map((h) => MongoClient.connect(`mongodb://${h.host}:${h.port}/?directConnection=true`)),
    );
    [primary, secondary] = members as [MongoClient, MongoClient];
    // Until it has synced, the second member serves no read and takes no profile command.
    await vi.waitFor(
      async () => {
        const hello = await secondary.db('admin').command({ hello: 1 });
        if (hello.secondary !== true) throw new Error('the second member is not a secondary yet');
      },
      { timeout: 30_000, interval: 200 },
    );
    await primary
      .db(target.dbName)
      .collection(target.collection)
      .insertMany([{ n: 0 }, { n: 1 }, { n: 2 }], { writeConcern: { w: 2 } });

    for (const member of [primary, secondary]) await member.db(target.dbName).command({ profile: 2 });

    tmp = createTempDb();
    const base = makeConnection('rs', uriToHostPort(replSet.getUri()));
    const connection = {
      ...base,
      advanced: { ...base.advanced, readPreference: 'secondary' as const, directConnection: false },
    };
    pool = new MongoPool({ repo: makeReader([connection]), vault: new SecretsVault(tmp.db, createSafeStorageMock()) });
    query = new QueryService(pool, new RecentQueryService(new RecentQueryRepo(tmp.db, createTempCipher())));
    docs = new DocumentService(pool);
  }, 120_000);

  beforeEach(async () => {
    before = await profiled();
  });

  afterAll(async () => {
    docs?.dispose();
    await pool?.disconnectAll();
    await primary?.close();
    await secondary?.close();
    tmp?.cleanup();
    await replSet?.stop();
  }, 60_000);

  describe.each(filters)('with %s filter', (_label, filter) => {
    it('counts for the query pane on the secondary', async () => {
      await expect(query.count({ ...target, filter })).resolves.toEqual({ count: 2 });
      expect(await served()).toEqual({ primary: 0, secondary: 1 });
    });

    it("counts on the primary when the query's own read preference says so", async () => {
      await expect(query.count({ ...target, filter, readPreference: 'primary' })).resolves.toEqual({ count: 2 });
      expect(await served()).toEqual({ primary: 1, secondary: 0 });
    });

    it('counts for the bulk delete and update confirms on the primary', async () => {
      await expect(docs.confirmDeleteMany({ ...target, filterJson: filter })).resolves.toMatchObject({ count: 2 });
      await expect(docs.confirmUpdateMany({ ...target, filterJson: filter, updateJson: '{"$set":{"n":9}}' })).resolves.toMatchObject({ count: 2 });
      expect(await served()).toEqual({ primary: 2, secondary: 0 });
    });
  });

  it("reads an Agent's distinct on the secondary", async () => {
    const client = await pool.readClient('rs');
    const lease = { client, signal: new AbortController().signal, assertStill: () => undefined, release: () => undefined };
    const gate = { acquire: async () => lease } as unknown as AgentGate;
    const input = { connectionId: 'rs', database: target.dbName, collection: target.collection, field: 'n', limit: 10 };
    await expect(runDistinct(input, { gate } as unknown as ToolContext)).resolves.toMatchObject({ count: 3 });
    expect(await served()).toEqual({ primary: 0, secondary: 1 });
  });
});
