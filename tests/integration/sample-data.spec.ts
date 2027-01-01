import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { IpcMainInvokeEvent } from 'electron';
import { MongoClient } from 'mongodb';
import { createRouter } from '../../electron/ipc/router';
import { registerDocChannels } from '../../electron/ipc/handlers/doc';
import { MongoPool } from '../../electron/mongo/MongoPool';
import { DocumentService } from '../../electron/mongo/DocumentService';
import { MetaService } from '../../electron/mongo/MetaService';
import { AuditRepo } from '../../electron/db/repositories/AuditRepo';
import { AuditService } from '../../electron/services/AuditService';
import { UndoStore } from '../../electron/services/UndoStore';
import { SecretsVault } from '../../electron/secrets/SecretsVault';
import { IPC_CHANNELS, type Envelope, type IpcApi } from '../../shared/ipc';
import { addSampleData } from '../../src/features/sampleData/addSampleData';
import { buildSampleData, SAMPLE_DB } from '../../src/features/sampleData/sampleDataset';
import { createSafeStorageMock } from '../helpers/safeStorageMock';
import { createTempCipher, createTempDb, type TempDb } from '../helpers/db';
import { invokeEvent, testSenderCheck } from '../helpers/ipcSender';
import { getSharedMongoUri, makeConnection, makeReader, uriToHostPort } from '../helpers/mongo';

/** The renderer's writer over the real channel: no other file uses the sample database's name. */
describe('sample data, end to end through doc:insertMany (#38)', () => {
  let client: MongoClient;
  let tmp: TempDb;
  let pool: MongoPool;
  let audit: AuditRepo;
  let api: Parameters<typeof addSampleData>[0];

  beforeAll(async () => {
    client = await MongoClient.connect(getSharedMongoUri());
  });
  afterAll(async () => {
    await client.close();
  });

  beforeEach(() => {
    const hp = uriToHostPort(getSharedMongoUri());
    tmp = createTempDb();
    const now = new Date().toISOString();
    for (const id of ['c1', 'ro']) {
      tmp.db
        .prepare(
          `INSERT INTO connections (id, name, connection_type, host, port, auth_mech, created_at, updated_at)
           VALUES (?, ?, 'standard', 'localhost', 27017, 'none', ?, ?)`,
        )
        .run(id, id, now, now);
    }
    pool = new MongoPool({
      repo: makeReader([makeConnection('c1', hp), makeConnection('ro', hp, { readOnly: true })]),
      vault: new SecretsVault(tmp.db, createSafeStorageMock()),
    });
    audit = new AuditRepo(tmp.db, createTempCipher());
    const handlers = new Map<string, (evt: IpcMainInvokeEvent, payload: unknown) => unknown>();
    const ipcMain = { handle: (channel: string, fn: (evt: IpcMainInvokeEvent, payload: unknown) => unknown) => void handlers.set(channel, fn) };
    registerDocChannels(
      createRouter(ipcMain, testSenderCheck, undefined, new AuditService(audit, pool, new UndoStore())),
      new DocumentService(pool),
    );
    const meta = new MetaService(pool);
    type InsertMany = IpcApi['doc']['insertMany'];
    const insertMany: InsertMany = async (input) => {
      const envelope = (await handlers.get(IPC_CHANNELS.docInsertMany)!(invokeEvent, input)) as Envelope<Awaited<ReturnType<InsertMany>>>;
      if (!envelope.ok) throw envelope.error;
      return envelope.data;
    };
    api = { meta: { listDatabases: (input) => meta.listDatabases(input) }, doc: { insertMany } };
  });

  afterEach(async () => {
    await pool.disconnectAll();
    await client.db(SAMPLE_DB).dropDatabase();
    tmp.cleanup();
  });

  const counts = () =>
    Promise.all(['customers', 'products', 'orders'].map((name) => client.db(SAMPLE_DB).collection(name).countDocuments()));

  it('is written once, audited, and every reference resolves on the server', async () => {
    expect((await addSampleData(api, 'c1', buildSampleData())).ok).toBe(true);
    expect(await counts()).toEqual([50, 30, 500]);
    expect(audit.list({ connectionId: 'c1', limit: 10 }).map((e) => [e.op, e.db_name, e.collection]).sort((a, b) => a[2]!.localeCompare(b[2]!))).toEqual([
      ['insertMany', SAMPLE_DB, 'customers'],
      ['insertMany', SAMPLE_DB, 'orders'],
      ['insertMany', SAMPLE_DB, 'products'],
    ]);
    const dangling = await client
      .db(SAMPLE_DB)
      .collection('orders')
      .aggregate([
        { $lookup: { from: 'customers', localField: 'customerId', foreignField: '_id', as: 'c' } },
        { $lookup: { from: 'products', localField: 'productId', foreignField: '_id', as: 'p' } },
        { $match: { $or: [{ c: { $size: 0 } }, { p: { $size: 0 } }] } },
      ])
      .toArray();
    expect(dangling).toEqual([]);
  });

  it('is refused when the database exists, whatever it holds, and changes nothing in it', async () => {
    await client.db(SAMPLE_DB).collection('mine').insertOne({ keep: true });

    const outcome = await addSampleData(api, 'c1', buildSampleData());

    expect(outcome).toMatchObject({ ok: false, written: [] });
    expect(await counts()).toEqual([0, 0, 0]);
    expect(await client.db(SAMPLE_DB).collection('mine').countDocuments()).toBe(1);
    expect(audit.list({ connectionId: 'c1', limit: 10 })).toEqual([]);
  });

  it('is refused by a Read-Only Connection, with nothing written', async () => {
    const outcome = await addSampleData(api, 'ro', buildSampleData());

    expect(outcome).toMatchObject({ ok: false, written: [] });
    expect(await counts()).toEqual([0, 0, 0]);
  });
});
