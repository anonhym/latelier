import dns from 'node:dns';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { MongoClient } from 'mongodb';
import { MongoPool } from '../../electron/mongo/MongoPool';
import type { SecretsVault } from '../../electron/secrets/SecretsVault';
import { makeConnection, makeReader, uriToHostPort } from '../helpers/mongo';
import { retryPortInUse } from '../helpers/startMongoMemoryServer';

/**
 * A replica set that advertises a host name the client cannot resolve, as a set
 * behind Docker or a VPN does, and `Direct connection` getting past it (#294).
 *
 * mongod refuses a member host it cannot resolve to itself, so the set has to
 * advertise a name that works for the server: `localhost`. The client alone is
 * then made unable to resolve it, by failing its DNS lookup in this process.
 */
let replSet: MongoMemoryReplSet;
let seed: { host: string; port: number };

beforeAll(async () => {
  replSet = await retryPortInUse(() => MongoMemoryReplSet.create({ replSet: { count: 1 } }));
  seed = uriToHostPort(replSet.getUri());
  const admin = new MongoClient(`mongodb://${seed.host}:${seed.port}/?directConnection=true`);
  try {
    await admin.connect();
    const { config } = await admin.db('admin').command({ replSetGetConfig: 1 });
    config.version += 1;
    config.members[0].host = `localhost:${seed.port}`;
    await admin.db('admin').command({ replSetReconfig: config, force: true });
    await vi.waitFor(async () => {
      if (!(await admin.db('admin').command({ hello: 1 })).isWritablePrimary) throw new Error('no primary yet');
    });
  } finally {
    await admin.close();
  }

  const lookup = dns.lookup;
  vi.spyOn(dns, 'lookup').mockImplementation(((hostname: string, ...rest: unknown[]) => {
    if (hostname !== 'localhost') return Reflect.apply(lookup, dns, [hostname, ...rest]);
    const done = rest.at(-1) as (err: NodeJS.ErrnoException) => void;
    done(Object.assign(new Error('getaddrinfo ENOTFOUND localhost'), { code: 'ENOTFOUND' }));
  }) as typeof dns.lookup);
});

afterAll(async () => {
  vi.restoreAllMocks();
  await replSet?.stop();
});

async function ping(directConnection: boolean): Promise<number> {
  const base = makeConnection(`direct-${directConnection}`, seed);
  const conn = { ...base, advanced: { ...base.advanced, serverSelectionTimeoutMs: 2000, directConnection } };
  const pool = new MongoPool({ repo: makeReader([conn]), vault: { decrypt: () => '' } as unknown as SecretsVault });
  try {
    await pool.connect(conn.id);
    return await pool.ping(conn.id);
  } finally {
    await pool.disconnectAll();
  }
}

describe('replica set advertising a host the client cannot resolve', () => {
  it('fails by following the advertised host', async () => {
    await expect(ping(false)).rejects.toThrow(/ENOTFOUND localhost/);
  });

  it('connects with Direct connection, which stays on the typed host', async () => {
    await expect(ping(true)).resolves.toBeGreaterThanOrEqual(0);
  });
});
