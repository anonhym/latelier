import type { AgentQueryKind, AgentQueryRequest, AgentQueryRequestSeed } from '@shared/types';
import { MAX_OPEN_QUERY_REQUESTS } from './agentLimits.ts';
import { AgentToolError } from './errorMap.ts';

/** Who files a request: the session and the names the user knows it by. */
export interface QueryRequestAuthor {
  sessionId: string;
  tokenName: string | null;
  clientName: string | null;
  /** The session's folder in display form, or null. */
  folder: string | null;
}

/** What a request asks the user to look at, as checked by the tool. */
export interface QueryRequestInput {
  connectionId: string;
  connectionName: string;
  database: string;
  collection: string;
  kind: AgentQueryKind;
  /** The query parts as the Agent sent them: for a find its filter, projection, sort, limit and skip, for an aggregate its pipeline. */
  parts: Record<string, unknown>;
  reason: string | null;
}

/** What filing decided, before anything is held: `add` files it, and is absent when the same query is already open. */
export interface QueryRequestPlan {
  id: string;
  add?: () => void;
}

interface Entry {
  request: AgentQueryRequest;
  key: string;
  /** The query parts as JSON text, kept out of the state the renderer is pushed. */
  partsJson: string;
}

/**
 * The same query: the target, the kind and the parts as sent. Object key order
 * is kept, since a sort's order is part of what it means; the reason is not
 * part of it. NUL separates the names, which a name can never hold.
 */
export function queryRequestKey(input: Pick<QueryRequestInput, 'connectionId' | 'database' | 'collection' | 'kind' | 'parts'>): string {
  return [input.connectionId, input.database, input.collection, input.kind, JSON.stringify(input.parts)].join('\u0000');
}

/**
 * Query requests (X28 §4.4, X30 §20), in memory only: an Agent asked the user
 * to look at a query in a pre-filled, unrun tab. Pure bookkeeping with an
 * injected clock and id source; the service tells it when a session ended or a
 * Connection stopped being shared, and the user's Open and Decline.
 */
export class QueryRequests {
  private entries = new Map<string, Entry>();
  /** Keys the user declined, per session: refused until the session ends. */
  private declined = new Map<string, Set<string>>();
  private now: () => number;
  private newId: () => string;

  constructor(now: () => number, newId: () => string) {
    this.now = now;
    this.newId = newId;
  }

  /**
   * Decides what a `show_query` call files, in X28 §4.4's order: a declined
   * query is refused, the same open query returns its id with nothing to add,
   * and a sixth open request in the session is refused. Holds nothing until
   * `add` runs, which the runner calls once the call's row is written.
   */
  plan(author: QueryRequestAuthor, input: QueryRequestInput): QueryRequestPlan {
    const key = queryRequestKey(input);
    if (this.declined.get(author.sessionId)?.has(key)) throw new AgentToolError('QUERY_DECLINED');
    let open = 0;
    for (const entry of this.entries.values()) {
      if (entry.request.sessionId !== author.sessionId) continue;
      if (entry.key === key) return { id: entry.request.id };
      open += 1;
    }
    if (open >= MAX_OPEN_QUERY_REQUESTS) throw new AgentToolError('QUERY_LIMIT');
    const id = this.newId();
    const request: AgentQueryRequest = {
      id,
      sessionId: author.sessionId,
      tokenName: author.tokenName,
      clientName: author.clientName,
      folder: author.folder,
      connectionId: input.connectionId,
      connectionName: input.connectionName,
      database: input.database,
      collection: input.collection,
      kind: input.kind,
      reason: input.reason,
      createdAt: new Date(this.now()).toISOString(),
    };
    return { id, add: () => void this.entries.set(id, { request, key, partsJson: JSON.stringify(input.parts) }) };
  }

  /** The user opened it: it goes, and what the tab is filled with comes back. Null when it is not open. With `keep` it stays. */
  open(id: string, keep = false): AgentQueryRequestSeed | null {
    const entry = this.entries.get(id);
    if (!entry) return null;
    if (!keep) this.entries.delete(id);
    const { kind, connectionId, database, collection } = entry.request;
    return { kind, connectionId, database, collection, request: entry.partsJson };
  }

  /** The user declined it: it goes, and its session cannot file the same query again. Returns whether one went. */
  decline(id: string): boolean {
    const entry = this.entries.get(id);
    if (!entry) return false;
    this.entries.delete(id);
    const { sessionId } = entry.request;
    let keys = this.declined.get(sessionId);
    if (!keys) {
      keys = new Set();
      this.declined.set(sessionId, keys);
    }
    keys.add(entry.key);
    return true;
  }

  /** The session's Agent was renamed: its requests show the new name. Returns whether one changed. */
  renameSession(sessionId: string, tokenName: string): boolean {
    let renamed = false;
    for (const entry of this.entries.values()) {
      if (entry.request.sessionId === sessionId) {
        entry.request = { ...entry.request, tokenName };
        renamed = true;
      }
    }
    return renamed;
  }

  /** The session ended: its requests go, and so do its declines. Returns whether a request went. */
  endSession(sessionId: string): boolean {
    this.declined.delete(sessionId);
    return this.removeWhere((r) => r.sessionId === sessionId);
  }

  /** The Connection was unshared, edited to point elsewhere or deleted. Returns whether a request went. */
  endConnection(connectionId: string): boolean {
    return this.removeWhere((r) => r.connectionId === connectionId);
  }

  /** Oldest first, the order they were filed in. Copies: a caller cannot change what is held here. */
  list(): AgentQueryRequest[] {
    return [...this.entries.values()].map((e) => ({ ...e.request }));
  }

  private removeWhere(test: (r: AgentQueryRequest) => boolean): boolean {
    let removed = false;
    for (const [id, entry] of this.entries) {
      if (test(entry.request)) {
        this.entries.delete(id);
        removed = true;
      }
    }
    return removed;
  }
}
