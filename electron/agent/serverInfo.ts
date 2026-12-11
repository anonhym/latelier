import { cutName } from './namespaceGuard.ts';

/** What `server_info` says of the deployment's shape (X27 §17.9). */
export type TopologyKind = 'standalone' | 'replicaSet' | 'sharded' | 'unknown';

/** What `server_info` returns, and nothing else from `buildInfo` (X27 §17.9). */
export interface ServerInfo {
  version: string | null;
  gitVersion: string | null;
  storageEngines: string[];
  topology: TopologyKind;
}

/** A server lists a handful of storage engines; the cut keeps a hostile reply from filling the answer. */
export const MAX_STORAGE_ENGINES = 16;

/** The part of the driver's topology description that is read: types only, never an address. */
export interface TopologySnapshot {
  type: string;
  serverTypes: readonly string[];
}

function textOrNull(value: unknown): string | null {
  return typeof value === 'string' ? cutName(value) : null;
}

/**
 * The `buildInfo` fields an Agent may read. Everything else in the reply
 * (build flags, allocator, the host's system info) is left behind.
 */
export function pickBuildInfo(reply: unknown): Omit<ServerInfo, 'topology'> {
  const source = typeof reply === 'object' && reply !== null ? (reply as Record<string, unknown>) : {};
  const engines = Array.isArray(source.storageEngines) ? source.storageEngines : [];
  return {
    version: textOrNull(source.version),
    gitVersion: textOrNull(source.gitVersion),
    storageEngines: engines
      .filter((engine): engine is string => typeof engine === 'string')
      .slice(0, MAX_STORAGE_ENGINES)
      .map((engine) => cutName(engine)),
  };
}

/**
 * The deployment's shape from the driver's topology type. `Single` is what a
 * direct connection reports even to a replica-set member, so then the one
 * server's own type decides.
 */
export function topologyKind(topology: TopologySnapshot | null): TopologyKind {
  if (topology === null) return 'unknown';
  switch (topology.type) {
    case 'ReplicaSetNoPrimary':
    case 'ReplicaSetWithPrimary':
      return 'replicaSet';
    // A load-balanced deployment fronts a sharded cluster, the only kind the driver supports there.
    case 'Sharded':
    case 'LoadBalanced':
      return 'sharded';
    case 'Single': {
      const [only] = topology.serverTypes;
      if (topology.serverTypes.length !== 1 || only === undefined) return 'unknown';
      if (only === 'Standalone') return 'standalone';
      if (only === 'Mongos') return 'sharded';
      return only.startsWith('RS') ? 'replicaSet' : 'unknown';
    }
    default:
      return 'unknown';
  }
}

/**
 * Reads the client's own topology description. The driver does not type
 * `MongoClient.topology` (it is internal), so each step is checked rather
 * than cast: a shape this does not recognise is `null`, never a guess.
 */
export function readTopology(client: unknown): TopologySnapshot | null {
  const description = (client as { topology?: { description?: unknown } } | null)?.topology?.description;
  if (typeof description !== 'object' || description === null) return null;
  const { type, servers } = description as { type?: unknown; servers?: unknown };
  if (typeof type !== 'string' || !(servers instanceof Map)) return null;
  const serverTypes = [...servers.values()]
    .map((server) => (server as { type?: unknown } | null)?.type)
    .filter((serverType): serverType is string => typeof serverType === 'string');
  return { type, serverTypes };
}
