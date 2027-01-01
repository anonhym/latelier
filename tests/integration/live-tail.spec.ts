import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Long, MongoClient } from 'mongodb';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { IPC_CHANNELS } from '@shared/ipc';
import type { LiveBatch, LiveChange, LiveStartInput } from '@shared/types';
import { createRouter } from '../../electron/ipc/router';
import { makeLiveEmitter, registerLiveChannels } from '../../electron/ipc/handlers/live';
import { MongoPool } from '../../electron/mongo/MongoPool';
import type { SecretsVault } from '../../electron/secrets/SecretsVault';
import { LiveTailService, MAX_LIVE_STREAMS } from '../../electron/services/LiveTailService';
import { expectSchemaReject } from '../helpers/ipcAssert';
import { testSenderCheck } from '../helpers/ipcSender';
import { createIpcShim } from '../helpers/ipcShim';
import { getSharedMongoUri, makeConnection, makeReader, uriToHostPort } from '../helpers/mongo';
import { retryPortInUse } from '../helpers/startMongoMemoryServer';

/** W21, main side, against a one-member replica set: a standalone server has no change streams. */
describe('live tail', () => {
  let replSet: MongoMemoryReplSet;
  let admin: MongoClient;
  let pool: MongoPool;
  let svc: LiveTailService;
  let batches: LiveBatch[];
  let coll: string;
  const dbName = 'live_tail';

  const col = () => admin.db(dbName).collection<{ _id: number | string; [k: string]: unknown }>(coll);
  const changes = (streamId?: string): LiveChange[] =>
    batches.filter((b) => streamId === undefined || b.streamId === streamId).flatMap((b) => b.changes);
  const input = (over: Partial<LiveStartInput> = {}): LiveStartInput => ({
    streamId: randomUUID(),
    connectionId: 'rs',
    dbName,
    collection: coll,
    filter: '',
    ...over,
  });
  /** Change streams open on the server, for this test's collection. */
  const openStreams = async (): Promise<number> => {
    const ops = await admin.db('admin').aggregate([{ $currentOp: { idleCursors: true, allUsers: true } }]).toArray();
    return ops.filter((op) => op.ns === `${dbName}.${coll}` && JSON.stringify(op).includes('$changeStream')).length;
  };

  beforeAll(async () => {
    replSet = await retryPortInUse(() => MongoMemoryReplSet.create({ replSet: { count: 1 } }));
    const hp = uriToHostPort(replSet.servers[0]!.getUri());
    admin = await MongoClient.connect(`mongodb://${hp.host}:${hp.port}/?directConnection=true`);
    pool = new MongoPool({
      repo: makeReader([
        // Read-only on purpose: watching is a read.
        makeConnection('rs', hp, { readOnly: true }),
        makeConnection('alone', uriToHostPort(getSharedMongoUri())),
      ]),
      vault: { get: () => null } as unknown as SecretsVault,
    });
  }, 120_000);

  afterAll(async () => {
    await pool?.disconnectAll();
    await admin?.close();
    await replSet?.stop();
  });

  beforeEach(() => {
    coll = `c_${randomUUID().slice(0, 8)}`;
    batches = [];
    svc = new LiveTailService({ pool, emit: (b) => batches.push(b) });
  });
  afterEach(() => svc.stopAll());

  it('feeds every kind of change once, in order, with exact types', async () => {
    await svc.start(input());
    await col().insertOne({ _id: 1, n: Long.fromNumber(3), d: 1.5, list: [1, 2, 3], old: true });
    await col().updateOne({ _id: 1 }, { $set: { d: 2.5 }, $unset: { old: '' } });
    await col().replaceOne({ _id: 1 }, { q: 1 });
    await col().deleteOne({ _id: 1 });
    await vi.waitFor(() => expect(changes()).toHaveLength(4), 5_000);

    const [insert, update, replace, del] = changes();
    expect(changes().map((c) => [c.seq, c.op, c.idJson])).toEqual([
      [1, 'insert', '{"$numberInt":"1"}'],
      [2, 'update', '{"$numberInt":"1"}'],
      [3, 'replace', '{"$numberInt":"1"}'],
      [4, 'delete', '{"$numberInt":"1"}'],
    ]);
    expect(JSON.parse(insert!.documentJson!)).toMatchObject({ n: { $numberLong: '3' }, d: { $numberDouble: '1.5' } });
    expect(JSON.parse(update!.setJson!)).toEqual({ d: { $numberDouble: '2.5' } });
    expect(update!.removed).toEqual(['old']);
    expect(JSON.parse(replace!.documentJson!)).toEqual({ _id: { $numberInt: '1' }, q: { $numberInt: '1' } });
    expect(del!.documentJson).toBeUndefined();
    expect(batches.some((b) => b.end)).toBe(false);
  });

  it('shows only documents the filter matches, and no delete', async () => {
    await svc.start(input({ filter: '{"$or":[{"status":"paid"},{"total":{"$gt":100}}]}' }));
    await col().insertMany([
      { _id: 'no', status: 'draft', total: 1 },
      { _id: 'paid', status: 'paid', total: 1 },
      { _id: 'big', status: 'draft', total: 500 },
    ]);
    await col().deleteOne({ _id: 'paid' });
    await col().updateOne({ _id: 'no' }, { $set: { status: 'paid' } });
    await vi.waitFor(() => expect(changes().at(-1)?.op).toBe('update'), 5_000);
    expect(changes().map((c) => `${c.op} ${c.idJson}`)).toEqual(['insert "paid"', 'insert "big"', 'update "no"']);
  });

  it('leaves deletes out even where a missing field matches', async () => {
    await svc.start(input({ filter: '{"status":{"$ne":"paid"}}' }));
    await col().insertOne({ _id: 1, status: 'draft' });
    await col().deleteOne({ _id: 1 });
    await col().insertOne({ _id: 2, status: 'draft' });
    await vi.waitFor(() => expect(changes().at(-1)?.idJson).toContain('2'), 5_000);
    expect(changes().map((c) => c.op)).toEqual(['insert', 'insert']);
  });

  it('refuses a filter it cannot apply before opening anything', async () => {
    await expect(svc.start(input({ filter: '{"$expr":{"$gt":["$a","$b"]}}' }))).rejects.toMatchObject({
      code: 'VALIDATION',
      message: expect.stringContaining('$expr'),
    });
  });

  it('closes the stream on the server on Stop, and sends nothing after', async () => {
    const one = input();
    await svc.start(one);
    expect(await openStreams()).toBe(1);
    await svc.stop(one.streamId);
    await vi.waitFor(async () => expect(await openStreams()).toBe(0), 5_000);
    await col().insertOne({ _id: 1 });
    await new Promise((r) => setTimeout(r, 300));
    expect(batches).toEqual([]);
    await expect(svc.stop(one.streamId)).resolves.toBeUndefined();
  });

  it('can be stopped while it is still starting', async () => {
    const one = input();
    const started = svc.start(one);
    await svc.stop(one.streamId);
    await expect(started).rejects.toMatchObject({ message: 'The live tail was stopped before it started.' });
    await vi.waitFor(async () => expect(await openStreams()).toBe(0), 5_000);
  });

  it.each(['', '{"status":"paid"}'])('says why it ended when the collection is dropped or renamed, filter %j', async (filter) => {
    await admin.db(dbName).createCollection(coll);
    await svc.start(input({ filter }));
    await col().drop();
    await vi.waitFor(() => expect(batches.at(-1)?.end).toEqual({ reason: 'dropped' }), 5_000);

    await admin.db(dbName).createCollection(coll);
    await svc.start(input({ filter }));
    await col().rename(`${coll}_2`);
    await vi.waitFor(() => expect(batches.at(-1)?.end).toEqual({ reason: 'renamed' }), 5_000);
  });

  it('ends with its Connection, and only then', async () => {
    const one = input();
    await svc.start(one);
    pool.emit('status', { id: 'other', status: 'disconnected' });
    pool.emit('status', { id: 'rs', status: 'connected' });
    expect(batches).toEqual([]);
    await pool.disconnect('rs');
    await vi.waitFor(() => expect(batches).toEqual([{ streamId: one.streamId, changes: [], skipped: 0, end: { reason: 'disconnected' } }]), 5_000);
    await vi.waitFor(async () => expect(await openStreams()).toBe(0), 5_000);
  });

  it('runs at most ten at once, and a stopped one frees its place', async () => {
    const inputs = Array.from({ length: MAX_LIVE_STREAMS }, () => input());
    await Promise.all(inputs.map((i) => svc.start(i)));
    await expect(svc.start(input())).rejects.toMatchObject({ code: 'VALIDATION', message: expect.stringContaining('10 collections') });
    await svc.stop(inputs[0]!.streamId);
    await expect(svc.start(inputs[1]!)).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(svc.start(inputs[0]!)).resolves.toBeUndefined();
  });

  it('names a server and a collection that cannot send changes', async () => {
    await expect(svc.start(input({ connectionId: 'alone' }))).rejects.toMatchObject({ details: { live: 'standalone' } });
    await admin.db(dbName).createCollection(coll, { viewOn: 'x', pipeline: [] });
    await expect(svc.start(input())).rejects.toMatchObject({ details: { live: 'not-a-collection' } });
    // Nothing is left behind by a Start that failed.
    await admin.db(dbName).dropCollection(coll);
    await Promise.all(Array.from({ length: MAX_LIVE_STREAMS }, () => svc.start(input())));
  });

  describe('through the router', () => {
    it('pushes a batch on the channel the window listens to, and nothing to a closed one', () => {
      const send = vi.fn();
      let destroyed = false;
      const batch: LiveBatch = { streamId: randomUUID(), changes: [], skipped: 0 };
      const emit = makeLiveEmitter(() => ({ send, isDestroyed: () => destroyed }) as never);
      emit(batch);
      expect(send.mock.calls).toEqual([['live:changes-event', batch]]);
      destroyed = true;
      emit(batch);
      makeLiveEmitter(() => null)(batch);
      expect(send).toHaveBeenCalledTimes(1);
    });

    it('starts and stops, and refuses a malformed call', async () => {
      const shim = createIpcShim();
      registerLiveChannels(createRouter(shim.ipcMain, testSenderCheck), svc);
      const one = input();
      expect(await shim.invoke(IPC_CHANNELS.liveStart, one)).toMatchObject({ ok: true });
      await col().insertOne({ _id: 1 });
      await vi.waitFor(() => expect(changes(one.streamId)).toHaveLength(1), 5_000);
      expect(await shim.invoke(IPC_CHANNELS.liveStop, { streamId: one.streamId })).toMatchObject({ ok: true });
      expectSchemaReject(await shim.invoke(IPC_CHANNELS.liveStart, { ...one, streamId: 'x' }), 'streamId');
      expectSchemaReject(await shim.invoke(IPC_CHANNELS.liveStart, { ...one, collection: '' }), 'collection');
      expectSchemaReject(await shim.invoke(IPC_CHANNELS.liveStop, {}), 'streamId');
    });
  });
});
