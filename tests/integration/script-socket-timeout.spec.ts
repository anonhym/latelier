import net from 'node:net';
import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from 'vitest';
import { MongoClient } from 'mongodb';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import type { ShellOutputEvent } from '@shared/types';
import { MongoPool } from '../../electron/mongo/MongoPool';
import type { SecretsVault } from '../../electron/secrets/SecretsVault';
import { ScriptService } from '../../electron/services/ScriptService';
import { ShellService } from '../../electron/services/ShellService';
import { makeConnection, makeReader, uriToHostPort } from '../helpers/mongo';
import { createTestSpawner, type TestSpawner } from '../helpers/runnerSpawner';
import { startMongoMemoryServer } from '../helpers/startMongoMemoryServer';

/**
 * A script or shell call slower than the Connection's Socket timeout reports
 * its real result, and a stopped one gives its sockets back (#1074).
 *
 * The server is this file's own, started with test commands, so a fail point can
 * hold one command back without touching any other file.
 */
const SOCKET_TIMEOUT_MS = 1_000;
const BLOCK_MS = 2_000;
const DB = 'script_socket_timeout';
/** 400 ms a document, so six take 2.4 s. */
const SLOW_FILTER = '{ $where: "sleep(400); return true" }';
/** The first batch holds 101 documents, so with 111 seeded the wait falls on a getMore. */
const SLOW_SECOND_BATCH = '{ $where: "if (this.n > 105) sleep(400); return true" }';

let server: MongoMemoryServer;
let admin: MongoClient;
let pool: MongoPool;
let spawner: TestSpawner;
let scripts: ScriptService;
let shells: ShellService;
let events: ShellOutputEvent[];
let relay: Awaited<ReturnType<typeof startRelay>>;

const items = () => admin.db(DB).collection('items');
const seed = (count: number) => items().insertMany(Array.from({ length: count }, (_, n) => ({ n })));

/** A relay to the server that can go silent, as a peer does when it vanishes without closing. */
async function startRelay() {
  const { host, port } = uriToHostPort(server.getUri());
  let silent = false;
  const open = new Set<net.Socket>();
  const relay = net.createServer((client) => {
    const upstream = net.connect(port, host);
    open.add(client);
    client.on('close', () => {
      open.delete(client);
      upstream.destroy();
    });
    upstream.on('close', () => client.destroy());
    client.on('error', () => client.destroy());
    upstream.on('error', () => upstream.destroy());
    client.on('data', (bytes) => void (silent || upstream.write(bytes)));
    upstream.on('data', (bytes) => void (silent || client.write(bytes)));
  });
  await new Promise<void>((resolve) => relay.listen(0, '127.0.0.1', resolve));
  return {
    port: (relay.address() as net.AddressInfo).port,
    /** Connections the app holds open through the relay. */
    open: () => open.size,
    goSilent: () => void (silent = true),
    stop: () => {
      for (const socket of open) socket.destroy();
      relay.close();
    },
  };
}

/** Holds the next `command` back, then lets it run. */
const holdBack = (command: string, blockTimeMS = BLOCK_MS) =>
  admin.db('admin').command({
    configureFailPoint: 'failCommand',
    mode: { times: 1 },
    data: { failCommands: [command], blockConnection: true, blockTimeMS },
  });

const run = async (source: string, connectionId = 'short') => {
  const r = await scripts.run({ connectionId, source, ejsonRelaxed: true, maxTimeMs: 20_000 });
  return JSON.parse(r.valueJson!) as unknown;
};

async function until(cond: () => boolean | Promise<boolean>, what: string, ms = 10_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await cond()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`timed out waiting for ${what}`);
}

const inProgress = async (match: object) =>
  (await admin.db('admin').aggregate([{ $currentOp: { allUsers: true } }, { $match: match }]).toArray()).length;

beforeAll(async () => {
  server = await startMongoMemoryServer({ instance: { args: ['--setParameter', 'enableTestCommands=1'] } });
  admin = await MongoClient.connect(server.getUri());
}, 120_000);

afterAll(async () => {
  await admin?.close();
  await server?.stop();
});

beforeEach(async () => {
  await admin.db(DB).dropDatabase();
  const base = makeConnection('short', uriToHostPort(server.getUri()), { defaultDb: DB });
  const advanced = { ...base.advanced, socketTimeoutMs: SOCKET_TIMEOUT_MS };
  relay = await startRelay();
  pool = new MongoPool({
    repo: makeReader([
      { ...base, advanced },
      { ...base, id: 'one', advanced: { ...advanced, maxPoolSize: 1 } },
      { ...base, id: 'relayed', host: '127.0.0.1', port: relay.port, advanced: { ...advanced, connectTimeoutMs: 1_000 } },
    ]),
    vault: { get: () => null } as unknown as SecretsVault,
  });
  spawner = createTestSpawner();
  events = [];
  scripts = new ScriptService({ pool, spawner });
  shells = new ShellService({ pool, spawner, emit: (e) => events.push(e) });
});

afterEach(async () => {
  await admin.db('admin').command({ configureFailPoint: 'failCommand', mode: 'off' });
  scripts.cancelAll();
  await shells.disposeAll();
  spawner.killAll();
  await pool.disconnectAll();
  relay.stop();
});

describe('a script call slower than the Socket timeout', () => {
  it('updateMany reports every document it updated', async () => {
    await seed(6);
    expect(await run(`db.items.updateMany(${SLOW_FILTER}, { $set: { done: true } })`)).toMatchObject({
      matchedCount: 6,
      modifiedCount: 6,
    });
    expect(await items().countDocuments({ done: true })).toBe(6);
  });

  it('a find whose second batch is slow returns every document', async () => {
    await seed(111);
    expect(await run(`db.items.find(${SLOW_SECOND_BATCH}).toArray().length`)).toBe(111);
  });

  it('a cursor from runCursorCommand whose second batch is slow returns every document', async () => {
    await seed(111);
    const command = `{ find: 'items', filter: ${SLOW_SECOND_BATCH} }`;
    expect(await run(`db.runCursorCommand(${command}).toArray().length`)).toBe(111);
  });

  it('runCommand returns the server reply', async () => {
    await seed(6);
    const command = `{ update: 'items', updates: [{ q: ${SLOW_FILTER}, u: { $set: { done: true } }, multi: true }] }`;
    expect(await run(`db.runCommand(${command})`)).toMatchObject({ ok: 1, n: 6, nModified: 6 });
  });

  it.each([
    ['admin().command', 'ping', 'db.admin().command({ ping: 1 })', { ok: 1 }],
    ['createIndex', 'createIndexes', 'db.items.createIndex({ n: 1 })', 'n_1'],
    ['drop', 'drop', 'db.items.drop()', true],
    ['listCollections', 'listCollections', 'db.listCollections().toArray().map((c) => c.name)', ['items']],
    ['cursor explain', 'explain', 'Object.keys(db.items.find().explain()).includes("queryPlanner")', true],
  ])('%s returns its real result', async (_what, command, source, expected) => {
    await seed(1);
    // Opens the pooled client first, whose own connect must not use up the fail point.
    await pool.readClient('short');
    await holdBack(command);
    const started = Date.now();
    const result = await run(source);
    // The call itself was the one held back.
    expect(Date.now() - started).toBeGreaterThanOrEqual(BLOCK_MS);
    if (typeof expected === 'object') expect(result).toMatchObject(expected);
    else expect(result).toEqual(expected);
  });

  it("the run's own limit still ends it", async () => {
    await seed(20);
    const started = Date.now();
    await expect(
      scripts.run({ connectionId: 'short', source: `db.items.find(${SLOW_FILTER}).toArray()`, maxTimeMs: 1_500 }),
    ).rejects.toMatchObject({ code: 'TIMEOUT' });
    expect(Date.now() - started).toBeLessThan(3_000);
  });
});

describe('a shell line slower than the Socket timeout', () => {
  /** Sends one line and answers what the session prints up to its next prompt. */
  async function say(line: string): Promise<string> {
    const { sessionId } = await shells.start({ connectionId: 'short' });
    const from = events.length;
    shells.write(sessionId, `${line}\n`);
    await until(() => events.slice(from).some((e) => e.kind === 'prompt'), 'the prompt');
    return events.slice(from).map((e) => e.data ?? '').join('');
  }

  it('updateMany reports every document it updated', async () => {
    await seed(6);
    expect(await say(`await db.items.updateMany(${SLOW_FILTER}, { $set: { done: true } })`)).toMatch(/modifiedCount"?: 6/);
    expect(await items().countDocuments({ done: true })).toBe(6);
  });

  it('a find whose second batch is slow returns every document', async () => {
    await seed(111);
    expect(await say(`'got ' + (await db.items.find(${SLOW_SECOND_BATCH}).toArray()).length`)).toContain('got 111');
  });

  it('runCommand returns the server reply', async () => {
    await seed(6);
    const command = `{ update: 'items', updates: [{ q: ${SLOW_FILTER}, u: { $set: { done: true } }, multi: true }] }`;
    expect(await say(`await db.runCommand(${command})`)).toMatch(/nModified"?: 6/);
  });
});

it.each([
  ['a script', () => scripts.run({ connectionId: 'short', source: '1' })],
  ['a shell', () => shells.start({ connectionId: 'short' })],
])('%s whose client cannot connect reports it as a failed connect, and starts nothing', async (_what, start) => {
  await pool.readClient('short');
  // The pooled client is already connected, so this fails the next one.
  const connect = vi.spyOn(MongoClient.prototype, 'connect').mockRejectedValueOnce(new Error('connect ECONNREFUSED'));
  await expect(start()).rejects.toMatchObject({ code: 'DB_ERROR', details: { errorCode: expect.any(String) as string } });
  connect.mockRestore();
  expect(spawner.spawns).toHaveLength(0);
});

describe('stopping while a call is slow', () => {
  /** Longer than `clientReleased` waits, so a call that ends by then was ended by the stop. The clean-up waits it out. */
  const HELD_MS = 5_000;
  const SLOW_CALL = "db.runCommand({ collMod: 'items' })";

  /** Resolves once the server is holding the slow call back. */
  const slowCallHeld = () => until(async () => (await inProgress({ 'command.collMod': 'items' })) > 0, 'the slow call');

  /** The clients opened for scripts and shells, and what the driver said of closing each. */
  let clients: { client: MongoClient; closedInUse: number; poolClosed: boolean }[];

  beforeEach(async () => {
    await seed(150);
    clients = [];
    const open = pool.openScriptClient.bind(pool);
    pool.openScriptClient = async (id, signal) => {
      const client = await open(id, signal);
      const seen = { client, closedInUse: 0, poolClosed: false };
      client.on('connectionClosed', () => void (seen.closedInUse += seen.poolClosed ? 0 : 1));
      client.on('connectionPoolClosed', () => void (seen.poolClosed = true));
      clients.push(seen);
      return client;
    };
  });

  /** The slow call's own socket was closed, then the rest: nothing is left waiting on the server. */
  const clientReleased = () => until(() => clients[0]!.closedInUse > 0 && clients[0]!.poolClosed, 'the client to close', 3_000);

  // runCommand never sees the abort signal, so only closing the client ends it.
  it.each([
    ['cancelling a run', 'short', SLOW_CALL, () => scripts.cancel('stop'), { code: 'TIMEOUT', message: 'script cancelled' }],
    ['disconnecting', 'short', SLOW_CALL, () => void pool.disconnect('short'), { code: 'DB_ERROR' }],
    ['a flip to read-only', 'short', SLOW_CALL, () => void pool.emit('read-only-enabled', 'short'), { code: 'READ_ONLY' }],
    ['quitting', 'short', SLOW_CALL, () => scripts.cancelAll(), { code: 'TIMEOUT', message: 'script cancelled' }],
    // The slow call holds the only connection, so closing the open cursor has none to go out on.
    [
      'cancelling a run that has one connection and an open cursor',
      'one',
      `const c = db.items.find(); c.next(); ${SLOW_CALL}`,
      () => scripts.cancel('stop'),
      { code: 'TIMEOUT', message: 'script cancelled' },
    ],
  ])('%s stops waiting at once and closes its connections', async (_what, connectionId, source, stop, error) => {
    await pool.readClient(connectionId);
    await holdBack('collMod', HELD_MS);
    const outcome = scripts
      .run({ connectionId, cancelToken: 'stop', source, maxTimeMs: 60_000 })
      .then(() => 'resolved', (e: unknown) => e);
    await slowCallHeld();

    const stopped = Date.now();
    stop();
    expect(await outcome).toMatchObject(error);
    expect(Date.now() - stopped).toBeLessThan(500);
    await clientReleased();
  });

  it.each<[string, (id: string) => unknown, number]>([
    ['stopping it', (id) => shells.stop(id), 0],
    ['disconnecting', () => pool.disconnect('short'), 1],
    ['a flip to read-only', () => pool.emit('read-only-enabled', 'short'), 1],
    ['quitting', () => shells.disposeAll(), 0],
  ])('%s ends a shell session at once and closes its connections', async (_what, stop, exitCode) => {
    const { sessionId } = await shells.start({ connectionId: 'short' });
    await holdBack('collMod', HELD_MS);
    shells.write(sessionId, `await ${SLOW_CALL}\n`);
    await slowCallHeld();
    const stopped = Date.now();
    await stop(sessionId);
    expect(events.at(-1)).toMatchObject({ sessionId, kind: 'exit', exitCode });
    expect(Date.now() - stopped).toBeLessThan(500);
    await clientReleased();
  });

  // Nothing here has a socket timeout: the driver's own monitoring is what notices.
  it('a server that goes silent ends the run and the session, and closes their connections', { timeout: 60_000 }, async () => {
    const { sessionId } = await shells.start({ connectionId: 'relayed' });
    const outcome = scripts
      .run({ connectionId: 'relayed', source: '(async () => { while (true) await db.runCommand({ ping: 1 }); })()', maxTimeMs: 60_000 })
      .then(() => 'resolved', (e: unknown) => e);
    let ended = false;
    void outcome.then(() => (ended = true));
    await until(() => clients.length === 2 && spawner.spawns.length === 2, 'the run');
    shells.write(sessionId, 'while (true) await db.runCommand({ ping: 1 })\n');
    await new Promise((r) => setTimeout(r, 500));
    expect(ended).toBe(false);
    relay.goSilent();
    // Either the call fails first, or the lost Connection stops the run.
    expect(['NETWORK', 'DB_ERROR', 'MONGO_ERROR']).toContain(((await outcome) as { code: string }).code);
    await until(() => shells.list().length === 0, 'the session to end', 40_000);
    await until(() => clients.every((c) => c.poolClosed), 'the clients to close', 40_000);
  });

  it.each<[string, () => Promise<unknown>, () => unknown]>([
    ['a run', () => scripts.run({ connectionId: 'relayed', source: '1', cancelToken: 'stop' }), () => scripts.cancel('stop')],
    ['a shell', () => shells.start({ connectionId: 'relayed' }), () => void pool.disconnect('relayed')],
  ])('stopping %s while its client connects answers at once and leaves nothing open', async (_what, start, stop) => {
    await pool.readClient('relayed');
    relay.goSilent();
    const before = relay.open();
    const outcome = start().then(() => 'started', (e: unknown) => e);
    await until(() => relay.open() > before, 'the client to start connecting');
    const stopped = Date.now();
    stop();
    expect(['TIMEOUT', 'DB_ERROR']).toContain(((await outcome) as { code: string }).code);
    expect(Date.now() - stopped).toBeLessThan(500);
    expect(spawner.spawns).toHaveLength(0);
    await pool.disconnect('relayed');
    await until(() => relay.open() === 0, 'every connection to close');
  });

  describe('a shell that is still starting', () => {
    let release: () => void;

    beforeEach(() => {
      const open = pool.openScriptClient;
      const gate = new Promise<void>((resolve) => (release = resolve));
      pool.openScriptClient = async (id, signal) => {
        const client = await open(id, signal);
        await gate;
        return client;
      };
    });

    it.each([
      ['a disconnect', () => pool.disconnect('short'), { code: 'DB_ERROR' }],
      ['a flip to read-only', () => pool.emit('read-only-enabled', 'short'), { code: 'READ_ONLY' }],
      ['quitting', () => shells.disposeAll(), { code: 'DB_ERROR' }],
    ])('fails on %s and closes the client it had opened', async (_what, interrupt, error) => {
      const outcome = shells.start({ connectionId: 'short' }).then(() => 'started', (e: unknown) => e);
      await until(() => clients.length === 1, 'the client');
      await interrupt();
      release();
      expect(await outcome).toMatchObject(error);
      expect(spawner.spawns).toHaveLength(0);
      await until(() => clients[0]!.poolClosed, 'the client to close');
    });

    it('is shared by a second start on the same connection', async () => {
      const both = [shells.start({ connectionId: 'short' }), shells.start({ connectionId: 'short' })];
      await until(() => clients.length === 1, 'the client');
      release();
      const [a, b] = await Promise.all(both);
      expect(b).toEqual(a);
      expect(clients).toHaveLength(1);
      expect(spawner.spawns).toHaveLength(1);
    });
  });

  it.each([
    ['a run', () => scripts.run({ connectionId: 'short', source: '1' })],
    ['a shell session', () => shells.start({ connectionId: 'short' })],
  ])('%s whose process cannot start closes its client', async (_what, start) => {
    spawner.spawn = () => {
      throw new Error('no process');
    };
    await expect(start()).rejects.toThrow('no process');
    await until(() => clients[0]!.poolClosed, 'the client to close');
  });
});
