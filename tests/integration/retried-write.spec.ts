import net from 'node:net';
import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { MongoClient, ObjectId } from 'mongodb';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { DocumentService } from '../../electron/mongo/DocumentService';
import { MongoPool } from '../../electron/mongo/MongoPool';
import type { SecretsVault } from '../../electron/secrets/SecretsVault';
import { makeConnection, makeReader, uriToHostPort } from '../helpers/mongo';
import { retryPortInUse } from '../helpers/startMongoMemoryServer';

/**
 * On a replica set the driver sends a write again when its connection drops.
 * With the server gone by then, what it throws is the failure to find a server
 * for the second attempt: nothing in it says that the first one was sent.
 */
describe('a write that landed before the network went away', () => {
  const target = { connectionId: 'c1', dbName: 'retried_write', collection: 'items' };
  let replSet: MongoMemoryReplSet;
  let admin: MongoClient;
  let proxy: net.Server;
  let pool: MongoPool;
  let docs: DocumentService;
  /** The command after whose answer the network goes away. */
  let cutAfter: string | null = null;
  const sockets = new Set<net.Socket>();

  const items = () => admin.db(target.dbName).collection(target.collection);

  beforeAll(async () => {
    replSet = await retryPortInUse(() => MongoMemoryReplSet.create({ replSet: { count: 1 } }));
    const upstream = uriToHostPort(replSet.servers[0]!.getUri());
    admin = await MongoClient.connect(`mongodb://${upstream.host}:${upstream.port}/?directConnection=true`);

    proxy = net.createServer((client) => {
      const server = net.connect(upstream.port, upstream.host);
      let sent = false;
      for (const s of [client, server]) {
        sockets.add(s);
        s.on('error', () => {});
        s.on('close', () => {
          sockets.delete(s);
          client.destroy();
          server.destroy();
        });
      }
      client.on('data', (chunk) => {
        if (cutAfter !== null && chunk.includes(cutAfter)) sent = true;
        server.write(chunk);
      });
      server.on('data', (chunk) => {
        if (!sent) {
          client.write(chunk);
          return;
        }
        // The server has done the write; its answer is lost.
        proxy.close();
        for (const s of sockets) s.destroy();
      });
    });
  }, 120_000);

  beforeEach(async () => {
    cutAfter = null;
    await items().deleteMany({});
    await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
    const conn = makeConnection(target.connectionId, {
      host: '127.0.0.1',
      port: (proxy.address() as net.AddressInfo).port,
    });
    pool = new MongoPool({
      repo: makeReader([
        { ...conn, advanced: { ...conn.advanced, directConnection: true, serverSelectionTimeoutMs: 1_000 } },
      ]),
      vault: { get: () => null } as unknown as SecretsVault,
    });
    docs = new DocumentService(pool);
    return async () => {
      docs.dispose();
      await pool.disconnectAll();
      for (const s of sockets) s.destroy();
      if (proxy.listening) await new Promise((resolve) => proxy.close(resolve));
    };
  });

  afterAll(async () => {
    await admin?.close();
    await replSet?.stop();
  });

  it.each(['insert', 'insertMany'] as const)('is reported as one that may have landed: %s', async (op) => {
    const _id = new ObjectId();
    const doc = `{"_id":{"$oid":"${_id.toHexString()}"}}`;
    await pool.connect(target.connectionId);
    cutAfter = 'insert';
    const write = op === 'insert' ? docs.insert({ ...target, docJson: doc }) : docs.insertMany({ ...target, docsJson: `[${doc}]` });
    const err = await write.catch((e: unknown) => e);
    expect(await items().countDocuments({ _id })).toBe(1);
    expect(err).toMatchObject({ code: 'NETWORK' });
    // The insertMany batch did land, so it must not be called zero.
    expect(err).not.toHaveProperty('details.insertedCount', 0);
  });
});
