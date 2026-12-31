import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, vi } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { MongoClient } from 'mongodb';
import type { Envelope } from '@shared/ipc';
import { IPC_CHANNELS } from '@shared/ipc';
import type { UndoResult } from '@shared/types';
import { createRouter } from '../../electron/ipc/router';
import { registerDocChannels } from '../../electron/ipc/handlers/doc';
import { registerAuditChannels } from '../../electron/ipc/handlers/audit';
import { MongoPool } from '../../electron/mongo/MongoPool';
import { DocumentService } from '../../electron/mongo/DocumentService';
import { ImportService } from '../../electron/mongo/ImportService';
import { AuditRepo } from '../../electron/db/repositories/AuditRepo';
import { AuditService } from '../../electron/services/AuditService';
import { UndoStore } from '../../electron/services/UndoStore';
import type { SecretsVault } from '../../electron/secrets/SecretsVault';
import type { Logger } from '../../electron/log';
import { createTempDb, createTempCipher, type TempDb } from '../helpers/db';
import { invokeEvent, testSenderCheck } from '../helpers/ipcSender';
import { makeConnection, makeReader, uriToHostPort } from '../helpers/mongo';
import { startMongoMemoryServer } from '../helpers/startMongoMemoryServer';

// The driver rethrows a connection lost during a bulk write as a
// `MongoBulkWriteError`, so only a really dropped connection shows what each
// `insertMany` caller reports.

const DB = 'dropped_insert';
const COLL = 'items';
const target = { connectionId: 'c1', dbName: DB, collection: COLL };

describe('a connection lost during a multi-document insert', () => {
  let server: MongoMemoryServer;
  let client: MongoClient;
  let pool: MongoPool;
  let tmp: TempDb;
  let docSvc: DocumentService;
  let auditRepo: AuditRepo;
  let invoke: <T>(channel: string, payload: unknown) => Promise<Envelope<T>>;

  /** Closes the connection on `insert` instead of answering, from the `skip`th one on. */
  const dropInserts = (mode: 'alwaysOn' | { skip: number } = 'alwaysOn') =>
    client.db('admin').command({
      configureFailPoint: 'failCommand',
      mode,
      data: { failCommands: ['insert'], closeConnection: true },
    });

  beforeAll(async () => {
    server = await startMongoMemoryServer({ instance: { args: ['--setParameter', 'enableTestCommands=1'] } });
    client = await MongoClient.connect(server.getUri());
  });

  afterAll(async () => {
    await client.close();
    await server.stop();
  });

  beforeEach(() => {
    tmp = createTempDb();
    tmp.db
      .prepare(
        `INSERT INTO connections (id, name, connection_type, host, port, auth_mech, created_at, updated_at)
         VALUES ('c1', 'conn-c1', 'standard', 'localhost', 27017, 'none', ?, ?)`,
      )
      .run(new Date().toISOString(), new Date().toISOString());
    pool = new MongoPool({
      repo: makeReader([makeConnection('c1', uriToHostPort(server.getUri()))]),
      vault: { get: () => null } as unknown as SecretsVault,
    });
    const log: Logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    docSvc = new DocumentService(pool, { log });
    auditRepo = new AuditRepo(tmp.db, createTempCipher());
    const auditSvc = new AuditService(auditRepo, pool, new UndoStore(), log);
    const handlers = new Map<string, (evt: typeof invokeEvent, payload: unknown) => unknown>();
    const router = createRouter(
      { handle: (channel, fn) => void handlers.set(channel, fn as never) },
      testSenderCheck,
      log,
      auditSvc,
    );
    registerDocChannels(router, docSvc);
    registerAuditChannels(router, auditSvc);
    invoke = async <T>(channel: string, payload: unknown) =>
      (await handlers.get(channel)!(invokeEvent, payload)) as Envelope<T>;
  });

  afterEach(async () => {
    await client.db('admin').command({ configureFailPoint: 'failCommand', mode: 'off' });
    docSvc.dispose();
    await pool.disconnectAll();
    await client.db(DB).dropDatabase();
    tmp.cleanup();
  });

  it('insertMany reports NETWORK, with no count when none is known', async () => {
    await dropInserts();
    const env = await invoke(IPC_CHANNELS.docInsertMany, { ...target, docsJson: '[{"_id":1},{"_id":2}]' });
    expect(env).toMatchObject({ ok: false, error: { code: 'NETWORK' } });
    expect(!env.ok && env.error.details).toBeFalsy();
  });

  it('insertMany reports NETWORK with the count of the batches that landed', async () => {
    // One insert command carries at most 100,000 documents, so these take two:
    // the first lands and the second loses the connection.
    await dropInserts({ skip: 1 });
    const docsJson = `[${Array.from({ length: 100_001 }, () => '{}').join(',')}]`;
    const env = await invoke(IPC_CHANNELS.docInsertMany, { ...target, docsJson });
    const landed = await client.db(DB).collection(COLL).countDocuments();
    expect(landed).toBeGreaterThan(0);
    expect(env).toMatchObject({ ok: false, error: { code: 'NETWORK', details: { insertedCount: landed } } });
  });

  it('Import reports NETWORK with the count of the batches that landed', async () => {
    await client.db(DB).createCollection(COLL);
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'latelier-dropped-'));
    try {
      const file = path.join(dir, 'docs.jsonl');
      await fs.writeFile(file, '{"_id":1}\n{"_id":2}\n{"_id":3}\n', 'utf8');
      await dropInserts({ skip: 1 });
      const svc = new ImportService(pool, { batchSize: 2 });
      await expect(svc.importFile({ ...target, path: file })).rejects.toMatchObject({
        code: 'NETWORK',
        details: { insertedCount: 2 },
      });
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('Undo of a delete reports NETWORK', async () => {
    await client.db(DB).collection<{ _id: number }>(COLL).insertMany([{ _id: 1 }, { _id: 2 }]);
    const confirmed = await invoke<{ confirmToken: string }>(IPC_CHANNELS.docConfirmDeleteMany, { ...target, filterJson: '{}' });
    const confirmToken = confirmed.ok ? confirmed.data.confirmToken : '';
    const deleted = await invoke(IPC_CHANNELS.docDeleteMany, { ...target, filterJson: '{}', confirmToken });
    expect(deleted.ok).toBe(true);
    const [entry] = auditRepo.list({ connectionId: 'c1', limit: 1 });
    await dropInserts();
    const env = await invoke<UndoResult>(IPC_CHANNELS.auditUndo, { entryId: entry!.id });
    expect(env).toMatchObject({ ok: false, error: { code: 'NETWORK' } });
  });
});
