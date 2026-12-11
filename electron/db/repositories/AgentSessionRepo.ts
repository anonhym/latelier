import type { Database, Statement } from 'better-sqlite3';
import type { AgentSessionEndReason, AgentSessionsQuery } from '@shared/types';
import type { Logger } from '../../log.ts';
import { sessionsFilter, sessionsOrderBy } from '../../agent/callQuery.ts';
import type { ColumnCipher } from '../columnCipher.ts';
import { openListedCell } from './listedCell.ts';

export interface AgentSessionEntry {
  id: string;
  tokenId: string;
  tokenName: string;
  clientName: string | null;
  clientVersion: string | null;
  /** Already cleaned by the caller (`cleanFolder`); sealed here. */
  folder: string | null;
  startedAt: string;
}

/** A stored session with its folder opened (cleaned, not yet in display form) and its call counts. */
export interface StoredAgentSession {
  id: string;
  tokenId: string | null;
  tokenName: string | null;
  clientName: string | null;
  clientVersion: string | null;
  folder: string | null;
  startedAt: string;
  endedAt: string | null;
  endReason: AgentSessionEndReason | null;
  callCount: number;
  refusedCount: number;
  failedCount: number;
  lastCallAt: string | null;
}

interface SessionDbRow {
  id: string;
  token_id: string | null;
  token_name: string | null;
  client_name: string | null;
  client_version: string | null;
  folder: Buffer | null;
  started_at: string;
  ended_at: string | null;
  end_reason: AgentSessionEndReason | null;
  call_count: number;
  refused_count: number;
  failed_count: number;
  last_call_at: string | null;
}

/** A neighbouring session of one Agent: enough to step to it, or past it when it is not shown. */
export interface SessionNeighbour {
  id: string;
  startedAt: string;
  endedAt: string | null;
}

/** What a token's sessions come to (X27 §17.7). */
export interface SessionCounts {
  sessionCount: number;
  emptySessionCount: number;
}

/** Which ended sessions a clear removes (X27 §17.7). */
export interface ClearSessionsSpec {
  scope: 'empty' | 'ended' | 'olderThan';
  tokenId?: string;
  /** Required with `olderThan`: an ISO time; sessions that ended before it match. */
  cutoff?: string;
}

// A session that backs a pending or later Proposal is kept (X28): the Proposal's evidence points at it.
const BACKING_SESSION_IDS = `
  SELECT b.session_id FROM agent_proposal_backers b
  JOIN agent_proposals p ON p.id = b.proposal_id
  WHERE p.status IN ('pending','later') AND b.session_id IS NOT NULL`;

/**
 * Agent sessions (X27 §16.2). A row is written when a session is first
 * counted and closed once, with the reason it ended. Only `folder` is sealed:
 * it names the OS user and their projects.
 */
export class AgentSessionRepo {
  private db: Database;
  private cipher: ColumnCipher;
  private log: Pick<Logger, 'warn'> | undefined;
  private insertStmt: Statement;
  private setClientInfoStmt: Statement<[string | null, string | null, string]>;
  private closeStmt: Statement<[string, AgentSessionEndReason, string]>;
  private closeOrphansStmt: Statement<[string]>;
  private deleteEndedStmt: Statement<[number]>;
  private findStmt: Statement<[string]>;
  private olderStmt: Statement;
  private newerStmt: Statement;
  private countsStmt: Statement;
  private listStmts = new Map<string, Statement>();

  constructor(db: Database, cipher: ColumnCipher, log?: Pick<Logger, 'warn'>) {
    this.db = db;
    this.cipher = cipher;
    this.log = log;
    this.insertStmt = db.prepare(`
      INSERT INTO agent_sessions (id, token_id, token_name, client_name, client_version, folder, started_at)
      VALUES (@id, @token_id, @token_name, @client_name, @client_version, @folder, @started_at)
    `);
    this.setClientInfoStmt = db.prepare(
      'UPDATE agent_sessions SET client_name = ?, client_version = ? WHERE id = ? AND client_name IS NULL AND client_version IS NULL',
    );
    this.closeStmt = db.prepare('UPDATE agent_sessions SET ended_at = ?, end_reason = ? WHERE id = ? AND ended_at IS NULL');
    this.closeOrphansStmt = db.prepare("UPDATE agent_sessions SET ended_at = ?, end_reason = 'unknown' WHERE ended_at IS NULL");
    // julianday rather than a text comparison, as in AgentReadLogRepo. A live session has no ended_at and is never matched.
    this.deleteEndedStmt = db.prepare(
      "DELETE FROM agent_sessions WHERE ended_at IS NOT NULL AND julianday(ended_at) < julianday('now', '-' || ? || ' days')",
    );
    this.findStmt = db.prepare('SELECT * FROM agent_sessions WHERE id = ?');
    this.olderStmt = db.prepare(`
      SELECT id, started_at, ended_at FROM agent_sessions
      WHERE token_id = @tokenId AND (started_at < @startedAt OR (started_at = @startedAt AND id < @id))
        AND NOT (ended_at IS NOT NULL AND call_count = 0)
      ORDER BY started_at DESC, id DESC LIMIT 1`);
    this.newerStmt = db.prepare(`
      SELECT id, started_at, ended_at FROM agent_sessions
      WHERE token_id = @tokenId AND (started_at > @startedAt OR (started_at = @startedAt AND id > @id))
        AND NOT (ended_at IS NOT NULL AND call_count = 0)
      ORDER BY started_at ASC, id ASC LIMIT 1`);
    // Shown sessions only: ended ones, and open ones the caller says are live.
    this.countsStmt = db.prepare(`
      SELECT token_id, COUNT(*) AS n, SUM(ended_at IS NOT NULL AND call_count = 0) AS empty
      FROM agent_sessions
      WHERE token_id IS NOT NULL AND (ended_at IS NOT NULL OR id IN (SELECT value FROM json_each(@live)))
      GROUP BY token_id`);
  }

  /** Throws when the row cannot be written: the caller then refuses the session. */
  insert(entry: AgentSessionEntry): void {
    this.insertStmt.run({
      id: entry.id,
      token_id: entry.tokenId,
      token_name: entry.tokenName,
      client_name: entry.clientName,
      client_version: entry.clientVersion,
      folder: entry.folder === null ? null : this.cipher.seal('agent_sessions', 'folder', entry.id, entry.folder),
      started_at: entry.startedAt,
    });
  }

  /** Writes the client info once: a row that already has any keeps it. True when it was written. */
  setClientInfoOnce(id: string, clientName: string | null, clientVersion: string | null): boolean {
    return this.setClientInfoStmt.run(clientName, clientVersion, id).changes > 0;
  }

  /** Closes a live session. A session already closed keeps its first reason. True when this call closed it. */
  close(id: string, endedAt: string, reason: AgentSessionEndReason): boolean {
    return this.closeStmt.run(endedAt, reason, id).changes > 0;
  }

  /** Closes every row a crash left open, as `unknown`. Returns how many. */
  closeOrphans(endedAt: string): number {
    return this.closeOrphansStmt.run(endedAt).changes;
  }

  /** Deletes sessions that ended more than `days` days ago. Live sessions are never deleted. */
  deleteEndedOlderThan(days: number): number {
    return this.deleteEndedStmt.run(days).changes;
  }

  findById(id: string): StoredAgentSession | null {
    const row = this.findStmt.get(id) as SessionDbRow | undefined;
    if (!row) return null;
    return this.toStored(row, row.folder === null ? null : this.cipher.open('agent_sessions', 'folder', row.id, row.folder));
  }

  /**
   * Descending on the query's sort, then `id`, keyset-paged on `(key, id)`
   * (X27 §17.7). The counts are the stored ones. A folder that cannot be
   * opened reads as none.
   */
  list(query: AgentSessionsQuery): StoredAgentSession[] {
    const { where, params } = sessionsFilter(query);
    const rows = this.prepared(where, query.sort).all({ ...params, limit: query.limit }) as SessionDbRow[];
    return rows.map((row) =>
      this.toStored(row, row.folder === null ? null : openListedCell(this.cipher, this.log, 'agent_sessions', 'folder', row.id, row.folder)),
    );
  }

  /**
   * The Agent's session just before (`older`) or after (`newer`) this one by
   * start time, skipping ended sessions with no call. Null at the end of the list.
   */
  neighbour(direction: 'older' | 'newer', tokenId: string, from: { startedAt: string; id: string }): SessionNeighbour | null {
    const stmt = direction === 'older' ? this.olderStmt : this.newerStmt;
    const row = stmt.get({ tokenId, startedAt: from.startedAt, id: from.id }) as { id: string; started_at: string; ended_at: string | null } | undefined;
    return row ? { id: row.id, startedAt: row.started_at, endedAt: row.ended_at } : null;
  }

  /**
   * Per token: its sessions, and its ended ones with no call. A token with none is absent.
   * An open row counts only when its id is in `liveIds`: the lists leave out an open row the app does not hold.
   */
  countsByToken(liveIds: readonly string[]): Map<string, SessionCounts> {
    const out = new Map<string, SessionCounts>();
    for (const row of this.countsStmt.all({ live: JSON.stringify(liveIds) }) as Array<{ token_id: string; n: number; empty: number | null }>) {
      out.set(row.token_id, { sessionCount: row.n, emptySessionCount: row.empty ?? 0 });
    }
    return out;
  }

  /** The ids of the ended sessions a clear would remove now, newest first. Never a live session, never one backing an open Proposal. */
  clearableIds(spec: ClearSessionsSpec): string[] {
    const clauses = ['ended_at IS NOT NULL', `id NOT IN (${BACKING_SESSION_IDS})`];
    const params: Record<string, string> = {};
    if (spec.scope === 'empty') clauses.push('call_count = 0');
    if (spec.scope === 'olderThan') {
      if (spec.cutoff === undefined) throw new Error('clearableIds: olderThan needs a cutoff');
      // julianday rather than a text comparison, as in deleteEndedOlderThan.
      clauses.push('julianday(ended_at) < julianday(@cutoff)');
      params.cutoff = spec.cutoff;
    }
    if (spec.tokenId !== undefined) {
      clauses.push('token_id = @tokenId');
      params.tokenId = spec.tokenId;
    }
    const rows = this.db
      .prepare(`SELECT id FROM agent_sessions WHERE ${clauses.join(' AND ')} ORDER BY started_at DESC, id DESC`)
      .all(params) as Array<{ id: string }>;
    return rows.map((r) => r.id);
  }

  /** How many Agent Read Log rows these sessions own. */
  countLogRows(ids: readonly string[]): number {
    if (ids.length === 0) return 0;
    const row = this.db
      .prepare('SELECT COUNT(*) AS n FROM agent_read_log WHERE session_id IN (SELECT value FROM json_each(@ids))')
      .get({ ids: JSON.stringify(ids) }) as { n: number };
    return row.n;
  }

  /**
   * Deletes these sessions and their log rows in one transaction. Each id is
   * checked again: one that is no longer ended, or that now backs an open
   * Proposal, is kept and its rows with it. Under the `empty` scope one that
   * has a call by now is kept too: a call still running when its session
   * ended writes its row after the end, while the dialog may be up. Rows with
   * no session are never touched.
   */
  deleteSessionsAndCalls(ids: readonly string[], scope: ClearSessionsSpec['scope'] = 'ended'): { sessions: number; calls: number } {
    if (ids.length === 0) return { sessions: 0, calls: 0 };
    const json = JSON.stringify(ids);
    const still = `id IN (SELECT value FROM json_each(@ids)) AND ended_at IS NOT NULL AND id NOT IN (${BACKING_SESSION_IDS})${
      scope === 'empty' ? ' AND call_count = 0' : ''
    }`;
    return this.db.transaction(() => {
      const calls = this.db.prepare(`DELETE FROM agent_read_log WHERE session_id IN (SELECT id FROM agent_sessions WHERE ${still})`).run({ ids: json }).changes;
      const sessions = this.db.prepare(`DELETE FROM agent_sessions WHERE ${still}`).run({ ids: json }).changes;
      return { sessions, calls };
    })();
  }

  private prepared(where: string, sort: AgentSessionsQuery['sort']): Statement {
    const orderBy = sessionsOrderBy(sort);
    // The statement depends on the sort as well as the filters: the same WHERE with two sorts must not share one.
    const key = `${where}\u0000${orderBy}`;
    let stmt = this.listStmts.get(key);
    if (!stmt) {
      stmt = this.db.prepare(`SELECT * FROM agent_sessions ${where} ${orderBy} LIMIT @limit`);
      this.listStmts.set(key, stmt);
    }
    return stmt;
  }

  private toStored(row: SessionDbRow, folder: string | null): StoredAgentSession {
    return {
      id: row.id,
      tokenId: row.token_id,
      tokenName: row.token_name,
      clientName: row.client_name,
      clientVersion: row.client_version,
      folder,
      startedAt: row.started_at,
      endedAt: row.ended_at,
      endReason: row.end_reason,
      callCount: row.call_count,
      refusedCount: row.refused_count,
      failedCount: row.failed_count,
      lastCallAt: row.last_call_at,
    };
  }
}
