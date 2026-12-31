import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { inspect } from 'node:util';
import { MongoClient } from 'mongodb';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import { AggregationService } from '../../electron/mongo/AggregationService';
import { CollectionAdminService } from '../../electron/mongo/CollectionAdminService';
import { DocumentService } from '../../electron/mongo/DocumentService';
import { ImportService } from '../../electron/mongo/ImportService';
import { IndexService } from '../../electron/mongo/IndexService';
import { MongoPool } from '../../electron/mongo/MongoPool';
import { MonitorService } from '../../electron/mongo/MonitorService';
import { QueryService } from '../../electron/mongo/QueryService';
import { AuditRepo } from '../../electron/db/repositories/AuditRepo';
import type { SecretsVault } from '../../electron/secrets/SecretsVault';
import { AuditService } from '../../electron/services/AuditService';
import type { RecentQueryService } from '../../electron/services/RecentQueryService';
import { UndoStore } from '../../electron/services/UndoStore';
import { IPC_CHANNELS } from '../../shared/ipc';
import { createTempCipher, createTempDb, type TempDb } from '../helpers/db';
import { makeConnection, makeReader, uriToHostPort } from '../helpers/mongo';
import { undoCaptureOf } from '../../electron/mongo/undo';
import { UserService } from '../../electron/mongo/UserService';
import { startMongoMemoryServer } from '../helpers/startMongoMemoryServer';

/**
 * An operation slower than the Connection's Socket timeout but inside its own
 * time limit reports its real result (#1067). The driver closes a socket the
 * server is silent on, and the server carries on with a write regardless, so
 * the user was told that a finished write had failed.
 *
 * The server is this file's own, started with test commands, so a fail point
 * can hold one command back without touching any other file.
 */
describe('operations slower than the Socket timeout', () => {
  const SOCKET_TIMEOUT_MS = 1_000;
  const BLOCK_MS = 2_000;
  const dbName = 'socket_timeout';
  const collection = 'items';
  const target = { connectionId: 'short-socket', dbName, collection };

  let server: MongoMemoryServer;
  let admin: MongoClient;
  let pool: MongoPool;
  let docs: DocumentService;
  let dir: string;

  const items = () => admin.db(dbName).collection(collection);
  const seed = (count: number) => items().insertMany(Array.from({ length: count }, (_, n) => ({ n })));

  /** Holds the next `command` back for longer than the Socket timeout, then lets it run. */
  const holdBack = (command: string, mode: { times: number } | { skip: number } = { times: 1 }) =>
    admin.db('admin').command({
      configureFailPoint: 'failCommand',
      mode,
      data: { failCommands: [command], blockConnection: true, blockTimeMS: BLOCK_MS },
    });

  beforeAll(async () => {
    server = await startMongoMemoryServer({ instance: { args: ['--setParameter', 'enableTestCommands=1'] } });
    admin = await MongoClient.connect(server.getUri());
    const conn = makeConnection(target.connectionId, uriToHostPort(server.getUri()));
    pool = new MongoPool({
      repo: makeReader([{ ...conn, advanced: { ...conn.advanced, socketTimeoutMs: SOCKET_TIMEOUT_MS } }]),
      vault: { get: () => null } as unknown as SecretsVault,
    });
    docs = new DocumentService(pool);
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'latelier-socket-timeout-'));
  }, 120_000);

  afterAll(async () => {
    docs?.dispose();
    await pool?.disconnectAll();
    await admin?.close();
    await server?.stop();
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await admin.db(dbName).dropDatabase();
    await admin.db(dbName).createCollection(collection);
  });

  afterEach(async () => {
    await admin.db('admin').command({ configureFailPoint: 'failCommand', mode: 'off' });
  });

  describe('bulk writes with a slow filter', () => {
    // 400 ms a document, so six take 2.4 s. `$function` rather than `$where`,
    // which the confirm step's countDocuments refuses.
    const filterJson = JSON.stringify({
      $expr: { $function: { body: 'function() { sleep(400); return true; }', args: [], lang: 'js' } },
    });

    // The confirm step runs while the collection is empty: its count has a time
    // limit of its own, and the token holds the filter, not the count.
    it('updateMany reports every document it updated', async () => {
      const input = { ...target, filterJson, updateJson: '{"$set":{"done":true}}' };
      const { confirmToken } = await docs.confirmUpdateMany(input);
      await seed(6);
      expect(await docs.updateMany({ ...input, confirmToken })).toMatchObject({ matchedCount: 6, modifiedCount: 6 });
      expect(await items().countDocuments({ done: true })).toBe(6);
    });

    it('deleteMany reports every document it deleted', async () => {
      const input = { ...target, filterJson };
      const { confirmToken } = await docs.confirmDeleteMany(input);
      await seed(6);
      expect(await docs.deleteMany({ ...input, confirmToken })).toMatchObject({ deletedCount: 6 });
      expect(await items().countDocuments({})).toBe(0);
    });
  });

  // Allowed 5 s or more by their own limit (#1104). Held back twice, because
  // the driver retries a read once.
  describe('slow reads', () => {
    const twice = { times: 2 };
    const reads = () => new QueryService(pool, {} as unknown as RecentQueryService);
    const pipelines = () => new AggregationService(pool, {} as unknown as RecentQueryService);

    beforeEach(() => seed(3));

    it('a count answers', async () => {
      await holdBack('aggregate', twice);
      expect(await reads().count({ ...target, filter: '{}' })).toEqual({ count: 3 });
    });

    it('a count of a filter only the count command takes answers', async () => {
      await holdBack('count', twice);
      expect(await reads().count({ ...target, filter: '{"$where":"true"}' })).toEqual({ count: 3 });
    });

    it('the count behind a bulk delete answers', async () => {
      await holdBack('aggregate', twice);
      expect(await docs.confirmDeleteMany({ ...target, filterJson: '{}' })).toMatchObject({ count: 3 });
    });

    it('one document is read', async () => {
      await holdBack('find', twice);
      expect((await reads().findOne({ ...target, filter: '{"n":1}' })).document).toMatchObject({ n: { $numberInt: '1' } });
    });

    it.each([
      ['sample', 0],
      ['count', 1],
    ])('a stage preview has its %s', async (_what, skip) => {
      await holdBack('aggregate', { skip });
      const preview = await pipelines().previewUpToStage({ ...target, stages: [{ id: 1, op: '$match', body: '{}', enabled: true }] });
      expect(preview).toMatchObject({ count: 3, sample: expect.objectContaining({ length: 3 }) });
    });
  });

  it('an export whose second batch is slow writes every document', async () => {
    // The first batch holds 101 documents, so the wait falls on a getMore.
    await seed(111);
    const recent = {} as unknown as RecentQueryService;
    const file = path.join(dir, 'export.jsonl');
    const result = await new QueryService(pool, recent).exportToFile(
      { ...target, filter: '{"$where":"if (this.n > 105) sleep(400); return true"}', format: 'jsonl', relaxed: true },
      file,
    );
    expect(result).toMatchObject({ written: 111, truncated: false });
    expect((await fs.readFile(file, 'utf8')).trimEnd().split('\n')).toHaveLength(111);
  });

  // A page is asked for in one batch, but the server never puts more than 16 MB in
  // a reply: of seven 4 MB documents, those from `n: 4` on come by a getMore.
  describe('a page too large for one batch', () => {
    const recent = {
      recordFind: async () => {},
      recordAggregation: async () => {},
    } as unknown as RecentQueryService;
    /** Lets every document through, and sleeps `ms[n]` on the way. */
    const slowAt = (ms: Record<number, number>): string =>
      JSON.stringify({
        $expr: {
          $function: {
            body: 'function(n, ms) { sleep(ms[n] || 0); return true; }',
            args: ['$n', { $literal: ms }],
            lang: 'js',
          },
        },
      });
    const find = (filter: string, limitMs: number) =>
      new QueryService(pool, recent, undefined, undefined, { queryTimeoutMs: () => limitMs }).find({
        ...target,
        filter,
        limit: 50,
        skip: 0,
      });
    const aggregate = (body: string, limitMs: number) =>
      new AggregationService(pool, recent, undefined, () => limitMs).run({
        ...target,
        stages: [{ id: 1, op: '$match', body, enabled: true }],
      });

    beforeEach(async () => {
      const pad = 'x'.repeat(4 * 1024 * 1024);
      await items().insertMany(Array.from({ length: 7 }, (_, n) => ({ n, pad })));
    });

    it('a find whose second batch is slow returns its whole page', async () => {
      const { documentsJson } = await find(slowAt({ 4: BLOCK_MS }), 20_000);
      expect(JSON.parse(documentsJson)).toHaveLength(7);
    });

    it('an aggregation whose second batch is slow returns every row and sample', async () => {
      const res = await aggregate(slowAt({ 4: BLOCK_MS }), 20_000);
      expect(JSON.parse(res.rowsJson)).toHaveLength(7);
      // Five samples are too large for one batch as well.
      expect(res.stageCounts).toEqual({ 1: 7 });
      expect(res.stageSamples[1]).toHaveLength(5);
    }, 40_000);

    // 1.5 s in the first batch and 3 s in the second: each is inside the limit,
    // and only the two together pass it.
    it.each([
      ['find', find],
      ['aggregation', aggregate],
    ])('the limit covers all the batches of a slow %s', async (_kind, read) => {
      await expect(read(slowAt({ 0: 1_500, 4: 1_000, 5: 1_000, 6: 1_000 }), 3_500)).rejects.toMatchObject({
        code: 'TIMEOUT',
      });
    }, 40_000);
  });

  it('createIndex reports the index it built', async () => {
    await seed(1);
    await holdBack('createIndexes');
    const created = await new IndexService(pool).create({ ...target, fields: [{ field: 'n', direction: 1 }], options: {} });
    expect(await items().indexExists(created.name)).toBe(true);
  });

  it('dropCollection reports the drop', async () => {
    await holdBack('drop');
    expect(await new CollectionAdminService(pool).drop(target)).toEqual({ dropped: true });
  });

  it('dropDatabase reports the drop', async () => {
    await holdBack('dropDatabase');
    expect(await new CollectionAdminService(pool).dropDatabase(target)).toEqual({ dropped: true });
  });

  it('an import reports the documents it inserted', async () => {
    const file = path.join(dir, 'import.jsonl');
    await fs.writeFile(file, '{"n":1}\n{"n":2}\n', 'utf8');
    await holdBack('insert');
    expect(await new ImportService(pool).importFile({ ...target, path: file })).toMatchObject({ inserted: 2, failed: 0 });
  });

  it('insert reports the document it inserted', async () => {
    await holdBack('insert');
    await docs.insert({ ...target, docJson: '{"n":1}' });
    expect(await items().countDocuments({})).toBe(1);
  });

  it('insertMany reports the documents it inserted', async () => {
    await holdBack('insert');
    expect(await docs.insertMany({ ...target, docsJson: '[{"n":1},{"n":2}]' })).toMatchObject({ insertedCount: 2 });
  });

  it('updateOne reports the document it updated', async () => {
    await seed(1);
    await holdBack('findAndModify');
    const input = { ...target, filterJson: '{"n":0}', updateJson: '{"$set":{"done":true}}' };
    expect(await docs.updateOne(input)).toMatchObject({ matchedCount: 1, modifiedCount: 1 });
  });

  it('updateOne with no Pre-image to pin to reports what its plain update did', async () => {
    await holdBack('update');
    const input = { ...target, filterJson: '{"n":0}', updateJson: '{"$set":{"done":true}}' };
    expect(await docs.updateOne(input)).toEqual({ matchedCount: 0, modifiedCount: 0 });
  });

  it('deleteOne reports the document it deleted', async () => {
    await seed(1);
    await holdBack('findAndModify');
    expect(await docs.deleteOne({ ...target, filterJson: '{"n":0}' })).toMatchObject({ deletedCount: 1 });
  });

  // These have a 3 s limit, which the 2 s hold stays inside.
  describe('collection and index changes', () => {
    const service = () => new CollectionAdminService(pool);

    it('create reports the collection it made', async () => {
      await holdBack('create');
      expect(await service().create({ ...target, collection: 'made', options: {} })).toEqual({ name: 'made' });
      expect(await admin.db(dbName).listCollections({ name: 'made' }).toArray()).toHaveLength(1);
    });

    it('create reports the view it made', async () => {
      await holdBack('create');
      const options = { viewOn: collection, pipeline: '[]' };
      expect(await service().create({ ...target, collection: 'made_view', options })).toEqual({ name: 'made_view' });
      expect(await admin.db(dbName).listCollections({ name: 'made_view' }).toArray()).toMatchObject([{ type: 'view' }]);
    });

    it('rename reports the new name', async () => {
      await holdBack('renameCollection');
      expect(await service().rename({ ...target, newName: 'renamed' })).toMatchObject({ name: 'renamed' });
    });

    it('modify reports that the rules changed', async () => {
      await holdBack('collMod');
      expect(await service().modify({ ...target, options: { validationLevel: 'off' } })).toEqual({ ok: true });
      expect(await items().options()).toMatchObject({ validationLevel: 'off' });
    });

    it('dropping an index reports the drop', async () => {
      await items().createIndex({ n: 1 }, { name: 'n_1' });
      await holdBack('dropIndexes');
      expect(await new IndexService(pool).drop({ ...target, name: 'n_1' })).toEqual({ dropped: true });
      expect(await items().indexExists('n_1')).toBe(false);
    });

    it.each([
      ['opens a client of its own for a short Socket timeout, and closes it', 1_000, 1],
      ['opens no extra client when the Socket timeout is long enough', 30_000, 0],
    ])('%s', async (_name, socketTimeoutMs, extraClients) => {
      const closed: boolean[] = [];
      const conn = makeConnection('counted', uriToHostPort(server.getUri()));
      const counted = new MongoPool({
        repo: makeReader([{ ...conn, advanced: { ...conn.advanced, socketTimeoutMs } }]),
        vault: { get: () => null } as unknown as SecretsVault,
        clientFactory: (uri, options) => {
          const client = new MongoClient(uri, options);
          const at = closed.push(false) - 1;
          client.on('topologyClosed', () => (closed[at] = true));
          return client;
        },
      });
      try {
        const where = { ...target, connectionId: 'counted' };
        const admins = new CollectionAdminService(counted);
        await admins.create({ ...where, collection: 'counted_ok', options: {} });
        await expect(admins.modify({ ...where, collection: 'missing', options: { validationLevel: 'off' } })).rejects.toThrow();
        // The Connection's own client stays open; each of the two operations closed any other.
        expect(closed).toEqual([false, ...Array.from({ length: extraClients * 2 }, () => true)]);
      } finally {
        await counted.disconnectAll();
      }
    });
  });

  describe('users, roles and the profiler', () => {
    const where = { connectionId: target.connectionId, dbName };
    const password = 'pw-that-must-not-leak';
    const newUser = { ...where, username: 'ann', password, roles: [{ role: 'read', db: dbName }] };

    afterEach(async () => {
      await admin.db(dbName).command({ dropAllUsersFromDatabase: 1 });
      await admin.db(dbName).command({ dropAllRolesFromDatabase: 1 });
    });

    it('creating a user reports the user it made', async () => {
      await holdBack('createUser');
      expect(await new UserService(pool).create(newUser)).toEqual({ ok: true });
      expect((await admin.db(dbName).command({ usersInfo: 'ann' })).users).toHaveLength(1);
    });

    it('creating a role reports the role it made', async () => {
      await holdBack('createRole');
      const role = { ...where, role: 'reader', privileges: '[]', roles: [{ role: 'read', db: dbName }] };
      expect(await new UserService(pool).createRole(role)).toEqual({ ok: true });
      expect((await admin.db(dbName).command({ rolesInfo: 'reader' })).roles).toHaveLength(1);
    });

    it('setting the profiler reports the new level', async () => {
      await holdBack('profile');
      try {
        expect(await new MonitorService(pool).setProfileLevel({ ...where, level: 1 })).toEqual({ ok: true });
        expect(await admin.db(dbName).command({ profile: -1 })).toMatchObject({ was: 1 });
      } finally {
        await admin.db(dbName).command({ profile: 0 });
      }
    });

    it('keeps the password out of every log line and error', async () => {
      const logged: unknown[][] = [];
      const log = (...line: unknown[]) => void logged.push(line);
      const conn = makeConnection(target.connectionId, uriToHostPort(server.getUri()));
      let clients = 0;
      const logging = new MongoPool({
        repo: makeReader([{ ...conn, advanced: { ...conn.advanced, socketTimeoutMs: SOCKET_TIMEOUT_MS } }]),
        vault: { get: () => null } as unknown as SecretsVault,
        log: { debug: log, info: log, warn: log, error: log },
        // A failed close is the one thing the extra client's path logs, so make every one fail.
        clientFactory: (uri, options) => {
          const client = new MongoClient(uri, options);
          if (clients++ === 0) return client;
          const close = client.close.bind(client);
          client.close = async () => {
            await close();
            throw new Error('close failed on purpose');
          };
          return client;
        },
      });
      const failure = (run: Promise<unknown>) => run.then(() => expect.unreachable('should have failed'), (err: unknown) => err);
      try {
        const users = new UserService(logging);
        await users.create(newUser);
        const refused = await failure(users.create(newUser));
        await admin.db('admin').command({
          configureFailPoint: 'failCommand',
          mode: { times: 1 },
          data: { failCommands: ['updateUser'], closeConnection: true },
        });
        const cutOff = await failure(users.update({ ...where, username: 'ann', patch: { password } }));

        expect(refused).toMatchObject({ code: 'CONFLICT' });
        expect(cutOff).toMatchObject({ code: 'NETWORK' });
        expect(logged.filter(([, msg]) => msg === 'close failed (long-wait client)')).toHaveLength(3);
        const everything = inspect([logged, refused, cutOff], { depth: Infinity, showHidden: true });
        expect(everything).not.toContain(password);
      } finally {
        await logging.disconnectAll();
      }
    });
  });

  // Undo is offered only when these reads finish. More than 101 documents make a
  // read ask for a second batch, which is the one held back.
  describe('the reads that make a write undoable', () => {
    const manyInput = { ...target, filterJson: '{}', updateJson: '{"$set":{"done":true}}' };

    it("updateOne's Pre-image", async () => {
      await seed(1);
      // Twice, because the driver retries a read once.
      await holdBack('find', { times: 2 });
      const result = await docs.updateOne({ ...manyInput, filterJson: '{"n":0}' });
      expect(undoCaptureOf(result)).toMatchObject({ preImage: expect.any(Uint8Array), postImage: expect.any(Uint8Array) });
    });

    it("deleteMany's Pre-images", async () => {
      await seed(150);
      const { confirmToken } = await docs.confirmDeleteMany(manyInput);
      await holdBack('getMore');
      expect(undoCaptureOf(await docs.deleteMany({ ...manyInput, confirmToken }))?.preImages).toHaveLength(150);
    });

    it.each([
      ['Pre-images', 0],
      ['Post-images', 1],
    ])("updateMany's %s", async (_name, skip) => {
      await seed(150);
      const { confirmToken } = await docs.confirmUpdateMany(manyInput);
      await holdBack('getMore', { skip });
      expect(undoCaptureOf(await docs.updateMany({ ...manyInput, confirmToken }))?.postImages).toHaveLength(150);
    });
  });

  // An Undo reported as failed is not marked undone, so the user is offered it again.
  describe('Undo', () => {
    let tmp: TempDb;
    let audit: AuditService;

    beforeEach(() => {
      tmp = createTempDb();
      const now = new Date().toISOString();
      tmp.db
        .prepare(
          `INSERT INTO connections (id, name, connection_type, host, port, auth_mech, created_at, updated_at)
           VALUES (?, 'short', 'standard', 'localhost', 27017, 'none', ?, ?)`,
        )
        .run(target.connectionId, now, now);
      audit = new AuditService(new AuditRepo(tmp.db, createTempCipher()), pool, new UndoStore());
    });

    afterEach(() => {
      tmp.cleanup();
    });

    /** Records `result` as the router does, then undoes it with `command` held back. */
    async function undoHoldingBack(command: string, channel: string, input: object, result: object) {
      const entryId = audit.record(channel, input, { ok: true, data: result }, Date.now(), 1);
      await holdBack(command);
      const undone = await audit.undo({ entryId: entryId! });
      expect(audit.list({ connectionId: target.connectionId })[0]!.undoneAt).toBeDefined();
      return undone;
    }

    it('of deleteOne reports the document it put back', async () => {
      await seed(1);
      const input = { ...target, filterJson: '{"n":0}' };
      const result = await docs.deleteOne(input);
      expect(await undoHoldingBack('insert', IPC_CHANNELS.docDeleteOne, input, result)).toEqual({ restored: 1, skipped: 0 });
      expect(await items().countDocuments({ n: 0 })).toBe(1);
    });

    it('of updateOne reports the document it restored', async () => {
      await seed(1);
      const input = { ...target, filterJson: '{"n":0}', updateJson: '{"$set":{"done":true}}' };
      const result = await docs.updateOne(input);
      expect(await undoHoldingBack('update', IPC_CHANNELS.docUpdateOne, input, result)).toEqual({ restored: 1, skipped: 0 });
      expect(await items().countDocuments({ done: true })).toBe(0);
    });

    it('of insertMany reports the documents it removed', async () => {
      const input = { ...target, docsJson: '[{"n":1},{"n":2}]' };
      const result = await docs.insertMany(input);
      expect(await undoHoldingBack('delete', IPC_CHANNELS.docInsertMany, input, result)).toEqual({ restored: 2, skipped: 0 });
      expect(await items().countDocuments({})).toBe(0);
    });

    it('of deleteMany reports the documents it put back', async () => {
      await seed(2);
      const input = { ...target, filterJson: '{}' };
      const { confirmToken } = await docs.confirmDeleteMany(input);
      const result = await docs.deleteMany({ ...input, confirmToken });
      expect(await undoHoldingBack('insert', IPC_CHANNELS.docDeleteMany, input, result)).toEqual({ restored: 2, skipped: 0 });
      expect(await items().countDocuments({})).toBe(2);
    });

    it('of a collection rename reports that the old name is back', async () => {
      const input = { ...target, newName: 'renamed' };
      const result = await new CollectionAdminService(pool).rename(input);
      expect(await undoHoldingBack('renameCollection', IPC_CHANNELS.collectionRename, input, result)).toEqual({ restored: 1, skipped: 0 });
      expect(await admin.db(dbName).listCollections({ name: collection }).toArray()).toHaveLength(1);
    });

    it('of a large insertMany reads its second batch', async () => {
      const input = { ...target, docsJson: JSON.stringify(Array.from({ length: 150 }, (_, n) => ({ n }))) };
      const result = await docs.insertMany(input);
      expect(await undoHoldingBack('getMore', IPC_CHANNELS.docInsertMany, input, result)).toEqual({ restored: 150, skipped: 0 });
    });

    it('of a large import reads its second batch', async () => {
      const file = path.join(dir, 'large.jsonl');
      await fs.writeFile(file, Array.from({ length: 150 }, (_, n) => `{"n":${n}}\n`).join(''), 'utf8');
      const input = { ...target, path: file };
      const result = await new ImportService(pool).importFile(input);
      expect(await undoHoldingBack('getMore', IPC_CHANNELS.dataImport, input, result)).toEqual({ restored: 150, skipped: 0 });
    });
  });
});
