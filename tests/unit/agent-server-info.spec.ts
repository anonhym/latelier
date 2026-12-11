import { describe, it, expect } from 'vitest';
import { MAX_STORAGE_ENGINES, pickBuildInfo, readTopology, topologyKind } from '../../electron/agent/serverInfo';

describe('pickBuildInfo', () => {
  it('keeps the version, the git version and the storage engines, and nothing else', () => {
    const reply = {
      version: '8.0.5',
      gitVersion: 'abc123',
      storageEngines: ['devnull', 'wiredTiger'],
      sysInfo: 'deprecated',
      sysinfo: { host: 'db1.internal' },
      buildEnvironment: { target_arch: 'x86_64' },
      openssl: { running: 'OpenSSL 3' },
      modules: ['enterprise'],
      ok: 1,
    };
    expect(pickBuildInfo(reply)).toEqual({ version: '8.0.5', gitVersion: 'abc123', storageEngines: ['devnull', 'wiredTiger'] });
  });

  it('cuts every string to 256 characters', () => {
    const out = pickBuildInfo({ version: 'v'.repeat(300), gitVersion: 'g'.repeat(300), storageEngines: ['e'.repeat(300)] });
    expect(out.version).toBe('v'.repeat(256));
    expect(out.gitVersion).toBe('g'.repeat(256));
    expect(out.storageEngines).toEqual(['e'.repeat(256)]);
  });

  it('keeps at most 16 storage engines, and only the strings among them', () => {
    const engines = Array.from({ length: 40 }, (_, i) => `engine-${i}`);
    expect(pickBuildInfo({ storageEngines: [1, null, ...engines] }).storageEngines).toEqual(engines.slice(0, MAX_STORAGE_ENGINES));
    expect(MAX_STORAGE_ENGINES).toBe(16);
  });

  it.each([undefined, null, 'text', 7, []])('answers a reply that is %j with no figures', (reply) => {
    expect(pickBuildInfo(reply)).toEqual({ version: null, gitVersion: null, storageEngines: [] });
  });

  it('leaves out a field of the wrong type', () => {
    expect(pickBuildInfo({ version: 8, gitVersion: { a: 1 }, storageEngines: 'wiredTiger' })).toEqual({
      version: null,
      gitVersion: null,
      storageEngines: [],
    });
  });
});

describe('topologyKind', () => {
  const snap = (type: string, ...serverTypes: string[]) => ({ type, serverTypes });

  it.each([
    ['ReplicaSetNoPrimary', 'replicaSet'],
    ['ReplicaSetWithPrimary', 'replicaSet'],
    ['Sharded', 'sharded'],
    ['LoadBalanced', 'sharded'],
    ['Unknown', 'unknown'],
    ['SomethingNew', 'unknown'],
  ])('maps the topology type %s to %s', (type, kind) => {
    expect(topologyKind(snap(type, 'Standalone'))).toBe(kind);
  });

  it('reads a direct connection (type Single) from the one server it holds', () => {
    expect(topologyKind(snap('Single', 'Standalone'))).toBe('standalone');
    expect(topologyKind(snap('Single', 'Mongos'))).toBe('sharded');
    for (const member of ['RSPrimary', 'RSSecondary', 'RSArbiter', 'RSOther', 'RSGhost']) {
      expect(topologyKind(snap('Single', member))).toBe('replicaSet');
    }
    expect(topologyKind(snap('Single', 'Unknown'))).toBe('unknown');
    expect(topologyKind(snap('Single', 'PossiblePrimary'))).toBe('unknown');
  });

  it('does not guess a Single topology that holds no server, or more than one', () => {
    expect(topologyKind(snap('Single'))).toBe('unknown');
    expect(topologyKind(snap('Single', 'Standalone', 'Standalone'))).toBe('unknown');
  });

  it('is unknown with no topology', () => {
    expect(topologyKind(null)).toBe('unknown');
  });
});

describe('readTopology', () => {
  const clientWith = (description: unknown) => ({ topology: { description } });

  it('reads the type and the server types, and never an address', () => {
    const servers = new Map([['db1.internal:27017', { type: 'RSPrimary', address: 'db1.internal:27017', hosts: ['db2.internal:27017'] }]]);
    const snapshot = readTopology(clientWith({ type: 'ReplicaSetWithPrimary', servers, setName: 'rs-prod' }));
    expect(snapshot).toEqual({ type: 'ReplicaSetWithPrimary', serverTypes: ['RSPrimary'] });
    expect(JSON.stringify(snapshot)).not.toMatch(/internal|rs-prod/);
  });

  it('skips a server that carries no string type', () => {
    const servers = new Map<string, unknown>([
      ['a', { type: 'Standalone' }],
      ['b', { type: 3 }],
      ['c', null],
    ]);
    expect(readTopology(clientWith({ type: 'Single', servers }))).toEqual({ type: 'Single', serverTypes: ['Standalone'] });
  });

  it.each([
    ['no client', null],
    ['no topology', {}],
    ['no description', { topology: {} }],
    ['a description that is not an object', clientWith('Single')],
    ['a null description', clientWith(null)],
    ['a type that is not text', clientWith({ type: 1, servers: new Map() })],
    ['servers that are not a Map', clientWith({ type: 'Single', servers: { a: { type: 'Standalone' } } })],
  ])('is null for %s', (_label, client) => {
    expect(readTopology(client)).toBeNull();
  });
});
