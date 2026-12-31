import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { MongoClient } from 'mongodb';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import { CollectionAdminService } from '../../electron/mongo/CollectionAdminService';
import { DocumentService } from '../../electron/mongo/DocumentService';
import { ImportService } from '../../electron/mongo/ImportService';
import { IndexService } from '../../electron/mongo/IndexService';
import { MongoPool } from '../../electron/mongo/MongoPool';
import { QueryService } from '../../electron/mongo/QueryService';
import { AuditRepo } from '../../electron/db/repositories/AuditRepo';
import type { SecretsVault } from '../../electron/secrets/SecretsVault';
import { AuditService } from '../../electron/services/AuditService';
import type { RecentQueryService } from '../../electron/services/RecentQueryService';
import { UndoStore } from '../../electron/services/UndoStore';
import { IPC_CHANNELS } from '../../shared/ipc';
import { createTempCipher, createTempDb, type TempDb } from '../helpers/db';
import { makeConnection, makeReader, uriToHostPort } from '../helpers/mongo';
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
  const holdBack = (command: string) =>
    admin.db('admin').command({
      configureFailPoint: 'failCommand',
      mode: { times: 1 },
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
  });
});
