import type { AgentConnectionRequest } from '@shared/types';

/** A request no new refusal has touched for this long is dropped (X27 §16.6). */
export const REQUEST_QUIET_MS = 30 * 60 * 1000;

/** The part of an Agent Read Log row a request is built from. */
export interface RequestSourceRow {
  sessionId: string | null;
  tokenName: string | null;
  clientName: string | null;
  connectionId: string | null;
  connectionName: string | null;
  database: string | null;
  collection: string | null;
  tool: string;
  outcome: string;
  /**
   * The row is a paused call's retry: the call came back carrying the user's
   * answer. Only such a row concludes a pause; a refusal of another call in
   * the same session, one that could not ask, is a call of its own.
   */
  answered: boolean;
}

export type ObserveResult = 'added' | 'updated' | 'ignored';

interface Entry {
  request: AgentConnectionRequest;
  lastAtMs: number;
  /** Paused calls whose retry has not been seen yet: each one's NOT_OPEN concludes it rather than counting again. */
  pendingPauses: number;
}

const key = (sessionId: string, connectionId: string): string => `${sessionId}\u0000${connectionId}`;

/**
 * Connection requests (X27 §16.6), in memory only: one per (session,
 * Connection), raised by a call refused `NOT_OPEN` or paused `INPUT_REQUIRED`.
 * Pure bookkeeping with an injected clock; the service decides when a
 * Connection opened, was unshared or a session ended, and tells this class.
 */
export class ConnectionRequests {
  private entries = new Map<string, Entry>();
  /** Pairs the user dismissed, per session: they make no new request until the session ends. */
  private dismissed = new Map<string, Set<string>>();
  /**
   * Pairs the user turned down in the Agent's host (declined or cancelled the
   * question), per session. Unlike a dismissal the request stays on screen and
   * keeps counting: the user answered the Agent, not the app.
   */
  private declinedInHost = new Map<string, Set<string>>();
  private now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  /**
   * One Agent Read Log row. Only `NOT_OPEN` and `INPUT_REQUIRED` count, and
   * only with a session, a Connection id and the name the runner read from
   * the repository. `NOT_SHARED` never does: an unknown id reads as not
   * shared, so a request built on it would let an Agent point the user at any
   * id it guessed.
   *
   * A paused call writes two rows, its asking round (`INPUT_REQUIRED`) and
   * its retry; the retry's `NOT_OPEN` (marked `answered`) concludes that same
   * call, so it is not counted again. Calls can overlap, so pauses are counted,
   * not inferred from the last outcome: the request stays `waiting` while any
   * is pending.
   */
  observe(row: RequestSourceRow, folder: string | null): ObserveResult {
    const waiting = row.outcome === 'INPUT_REQUIRED';
    if (!waiting && row.outcome !== 'NOT_OPEN') return 'ignored';
    const { sessionId, connectionId, connectionName } = row;
    if (sessionId === null || connectionId === null || connectionName === null) return 'ignored';
    if (this.isDismissed(sessionId, connectionId)) return 'ignored';
    const nowMs = this.now();
    const at = new Date(nowMs).toISOString();
    const existing = this.entries.get(key(sessionId, connectionId));
    if (existing) {
      const concludesPause = !waiting && row.answered && existing.pendingPauses > 0;
      existing.pendingPauses += waiting ? 1 : concludesPause ? -1 : 0;
      existing.request = {
        ...existing.request,
        connectionName,
        lastAt: at,
        count: existing.request.count + (concludesPause ? 0 : 1),
        lastTool: row.tool,
        database: row.database,
        collection: row.collection,
        lastOutcome: existing.pendingPauses > 0 ? 'waiting' : 'refused',
      };
      existing.lastAtMs = nowMs;
      return 'updated';
    }
    this.entries.set(key(sessionId, connectionId), {
      lastAtMs: nowMs,
      pendingPauses: waiting ? 1 : 0,
      request: {
        sessionId,
        tokenName: row.tokenName,
        clientName: row.clientName,
        folder,
        connectionId,
        connectionName,
        firstAt: at,
        lastAt: at,
        count: 1,
        lastTool: row.tool,
        database: row.database,
        collection: row.collection,
        lastOutcome: waiting ? 'waiting' : 'refused',
      },
    });
    return 'added';
  }

  /** The user dismissed the pair: its request goes, and the pair makes none for the rest of the session. Returns whether a request went. */
  dismiss(sessionId: string, connectionId: string): boolean {
    let pairs = this.dismissed.get(sessionId);
    if (!pairs) {
      pairs = new Set();
      this.dismissed.set(sessionId, pairs);
    }
    pairs.add(connectionId);
    return this.entries.delete(key(sessionId, connectionId));
  }

  /** Whether the user dismissed this pair in this session: the Agent is then told not to retry. */
  isDismissed(sessionId: string, connectionId: string): boolean {
    return this.dismissed.get(sessionId)?.has(connectionId) === true;
  }

  /** The user declined or cancelled the question in the Agent's host: later calls for the pair do not ask again this session. */
  declineInHost(sessionId: string, connectionId: string): void {
    let pairs = this.declinedInHost.get(sessionId);
    if (!pairs) {
      pairs = new Set();
      this.declinedInHost.set(sessionId, pairs);
    }
    pairs.add(connectionId);
  }

  /** Whether the user turned this pair down, in the app or in the Agent's host: the Agent is then told not to retry and is not asked again. */
  isOpenDeclined(sessionId: string, connectionId: string): boolean {
    return this.isDismissed(sessionId, connectionId) || this.declinedInHost.get(sessionId)?.has(connectionId) === true;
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

  /** The session ended: its requests go, and so do its dismissals. Returns whether a request went. */
  endSession(sessionId: string): boolean {
    this.dismissed.delete(sessionId);
    this.declinedInHost.delete(sessionId);
    return this.removeWhere((r) => r.sessionId === sessionId);
  }

  /**
   * The Connection opened: the user's earlier no (a dismissal in the app, a
   * decline in the host) answered a question about a closed Connection, so a
   * later call after it closes again may ask once more.
   */
  clearMarks(connectionId: string): void {
    for (const pairs of this.dismissed.values()) pairs.delete(connectionId);
    for (const pairs of this.declinedInHost.values()) pairs.delete(connectionId);
  }

  /** The Connection opened, was unshared or deleted. Returns whether a request went. */
  endConnection(connectionId: string): boolean {
    return this.removeWhere((r) => r.connectionId === connectionId);
  }

  /** Drops the requests quiet for `REQUEST_QUIET_MS` or more. Returns whether one went. */
  expire(): boolean {
    const nowMs = this.now();
    let removed = false;
    for (const [k, entry] of this.entries) {
      if (nowMs - entry.lastAtMs >= REQUEST_QUIET_MS) {
        this.entries.delete(k);
        removed = true;
      }
    }
    return removed;
  }

  /** Newest `lastAt` first. Copies: a caller cannot change what is held here. */
  list(): AgentConnectionRequest[] {
    return [...this.entries.values()]
      .sort(
        (a, b) =>
          b.lastAtMs - a.lastAtMs ||
          a.request.sessionId.localeCompare(b.request.sessionId) ||
          a.request.connectionId.localeCompare(b.request.connectionId),
      )
      .map((e) => ({ ...e.request }));
  }

  get size(): number {
    return this.entries.size;
  }

  private removeWhere(test: (r: AgentConnectionRequest) => boolean): boolean {
    let removed = false;
    for (const [k, entry] of this.entries) {
      if (test(entry.request)) {
        this.entries.delete(k);
        removed = true;
      }
    }
    return removed;
  }
}
