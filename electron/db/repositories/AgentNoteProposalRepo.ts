import { randomUUID } from 'node:crypto';
import type { Database, Statement } from 'better-sqlite3';
import type { AgentNoteLineStatus, AgentNoteProposalStatus, AgentNoteProposalsQuery } from '@shared/types';
import type { Logger } from '../../log.ts';
import type { ColumnCipher } from '../columnCipher.ts';
import { openListedCell } from './listedCell.ts';

/** A Note Proposal as stored, without its lines. */
export interface StoredNoteProposal {
  id: string;
  status: AgentNoteProposalStatus;
  connectionId: string;
  connectionName: string;
  dbName: string;
  collection: string;
  tokenId: string;
  tokenName: string | null;
  sessionId: string | null;
  clientName: string | null;
  createdAt: string;
  updatedAt: string;
  decidedAt: string | null;
  expiresAt: string;
}

/** A line as stored, its text opened; null when the cell cannot be opened. */
export interface StoredNoteLine {
  id: string;
  proposalId: string;
  field: string;
  text: string | null;
  status: AgentNoteLineStatus;
  noteId: string | null;
}

/** Who filed or last touched a Proposal: the session's identity, copied at write time. */
export interface NoteProposalAuthorRow {
  tokenId: string;
  tokenName: string | null;
  sessionId: string | null;
  clientName: string | null;
}

export type NewNoteProposal = NoteProposalAuthorRow & {
  id: string;
  connectionId: string;
  connectionName: string;
  dbName: string;
  collection: string;
  createdAt: string;
  expiresAt: string;
};

interface ProposalDbRow {
  id: string;
  status: AgentNoteProposalStatus;
  connection_id: string;
  connection_name: string;
  db_name: string;
  collection: string;
  token_id: string;
  token_name: string | null;
  session_id: string | null;
  client_name: string | null;
  created_at: string;
  updated_at: string;
  decided_at: string | null;
  expires_at: string;
}

interface LineDbRow {
  id: string;
  proposal_id: string;
  field_path: string;
  body: Buffer;
  status: AgentNoteLineStatus;
  note_id: string | null;
}

const OPEN_SQL = "status IN ('pending', 'later')";

/** A bound on one listing: open Proposals are capped per Agent and decided ones are pruned after 90 days, so this is only a guard. */
export const NOTE_PROPOSAL_LIST_MAX = 500;

/**
 * Note Proposals (X31 §2). Only a line's `body` is sealed, against the line's
 * own id: it is the Agent's text and can quote a value. Names stay
 * plaintext, as in the Agent Read Log and X28's Proposals.
 */
export class AgentNoteProposalRepo {
  private db: Database;
  private cipher: ColumnCipher;
  private log: Pick<Logger, 'warn'> | undefined;
  private insertStmt: Statement;
  private findStmt: Statement<[string]>;
  private findOpenStmt: Statement<[string, string, string, string]>;
  private countOpenStmt: Statement<[string]>;
  private listOpenStmt: Statement<[]>;
  private listOpenByTokenStmt: Statement<[string]>;
  private lineFieldsStmt: Statement<[string]>;
  private touchStmt: Statement;
  private findLineStmt: Statement<[string, string]>;
  private insertLineStmt: Statement;
  private replaceLineStmt: Statement<[Buffer, string]>;
  private linesStmt: Statement<[string]>;
  private setLineStmt: Statement<[AgentNoteLineStatus, string | null, string]>;
  private expireDueStmt: Statement<[string, string]>;
  private deleteDecidedLinesStmt: Statement<[number]>;
  private deleteDecidedStmt: Statement<[number]>;
  private listStmts = new Map<string, Statement>();

  constructor(db: Database, cipher: ColumnCipher, log?: Pick<Logger, 'warn'>) {
    this.db = db;
    this.cipher = cipher;
    this.log = log;
    this.insertStmt = db.prepare(`
      INSERT INTO agent_note_proposals (id, status, connection_id, connection_name, db_name, collection, token_id, token_name,
        session_id, client_name, created_at, updated_at, expires_at)
      VALUES (@id, 'pending', @connection_id, @connection_name, @db_name, @collection, @token_id, @token_name,
        @session_id, @client_name, @created_at, @created_at, @expires_at)
    `);
    this.findStmt = db.prepare('SELECT * FROM agent_note_proposals WHERE id = ?');
    this.findOpenStmt = db.prepare(
      `SELECT * FROM agent_note_proposals WHERE token_id = ? AND connection_id = ? AND db_name = ? AND collection = ? AND ${OPEN_SQL}`,
    );
    this.countOpenStmt = db.prepare(`SELECT COUNT(*) AS n FROM agent_note_proposals WHERE token_id = ? AND ${OPEN_SQL}`);
    this.listOpenStmt = db.prepare(`SELECT * FROM agent_note_proposals WHERE ${OPEN_SQL} ORDER BY created_at, id`);
    this.listOpenByTokenStmt = db.prepare(`SELECT * FROM agent_note_proposals WHERE token_id = ? AND ${OPEN_SQL} ORDER BY created_at, id`);
    this.lineFieldsStmt = db.prepare('SELECT field_path FROM agent_note_proposal_lines WHERE proposal_id = ?');
    this.touchStmt = db.prepare(`
      UPDATE agent_note_proposals SET updated_at = @updated_at, expires_at = @expires_at,
        token_name = @token_name, session_id = @session_id, client_name = @client_name
      WHERE id = @id AND ${OPEN_SQL}
    `);
    this.findLineStmt = db.prepare('SELECT id FROM agent_note_proposal_lines WHERE proposal_id = ? AND field_path = ?');
    this.insertLineStmt = db.prepare(`
      INSERT INTO agent_note_proposal_lines (id, proposal_id, field_path, body, status)
      VALUES (@id, @proposal_id, @field_path, @body, 'pending')
    `);
    // A replaced line is the Agent's new suggestion for the target: pending again, whatever became of the old text.
    this.replaceLineStmt = db.prepare("UPDATE agent_note_proposal_lines SET body = ?, status = 'pending', note_id = NULL WHERE id = ?");
    this.linesStmt = db.prepare('SELECT * FROM agent_note_proposal_lines WHERE proposal_id = ? ORDER BY field_path');
    this.setLineStmt = db.prepare('UPDATE agent_note_proposal_lines SET status = ?, note_id = ? WHERE id = ?');
    this.expireDueStmt = db.prepare(`UPDATE agent_note_proposals SET status = 'expired', decided_at = ? WHERE ${OPEN_SQL} AND expires_at <= ?`);
    // julianday rather than a text comparison, as in AgentReadLogRepo. An open Proposal has no decided_at and is never matched.
    const decidedOld = `status NOT IN ('pending', 'later') AND decided_at IS NOT NULL AND julianday(decided_at) < julianday('now', '-' || ? || ' days')`;
    this.deleteDecidedLinesStmt = db.prepare(
      `DELETE FROM agent_note_proposal_lines WHERE proposal_id IN (SELECT id FROM agent_note_proposals WHERE ${decidedOld})`,
    );
    this.deleteDecidedStmt = db.prepare(`DELETE FROM agent_note_proposals WHERE ${decidedOld}`);
  }

  /** Runs `fn` in one SQLite transaction; nested in another it is a savepoint. */
  transaction<T>(fn: () => T): T {
    return this.db.transaction(fn)();
  }

  /** A new pending Proposal with no line yet. */
  insert(p: NewNoteProposal): void {
    this.insertStmt.run({
      id: p.id,
      connection_id: p.connectionId,
      connection_name: p.connectionName,
      db_name: p.dbName,
      collection: p.collection,
      token_id: p.tokenId,
      token_name: p.tokenName,
      session_id: p.sessionId,
      client_name: p.clientName,
      created_at: p.createdAt,
      expires_at: p.expiresAt,
    });
  }

  findById(id: string): StoredNoteProposal | null {
    const row = this.findStmt.get(id) as ProposalDbRow | undefined;
    return row ? toStored(row) : null;
  }

  /** This token's open Proposal for a Database or Collection; there is at most one. */
  findOpen(tokenId: string, connectionId: string, dbName: string, collection: string): StoredNoteProposal | null {
    const row = this.findOpenStmt.get(tokenId, connectionId, dbName, collection) as ProposalDbRow | undefined;
    return row ? toStored(row) : null;
  }

  /** How many open Note Proposals this token holds; X28's are counted apart. */
  countOpen(tokenId: string): number {
    return (this.countOpenStmt.get(tokenId) as { n: number }).n;
  }

  /** Every open Proposal, or one Agent's, oldest first. */
  listOpen(tokenId?: string): StoredNoteProposal[] {
    const rows = tokenId === undefined ? this.listOpenStmt.all() : this.listOpenByTokenStmt.all(tokenId);
    return (rows as ProposalDbRow[]).map(toStored);
  }

  /** The field paths a Proposal holds lines for, in no order, without opening any text. */
  lineFields(proposalId: string): string[] {
    return (this.lineFieldsStmt.all(proposalId) as Array<{ field_path: string }>).map((r) => r.field_path);
  }

  /** A submit touched an open Proposal: its clock restarts, and it names the session that touched it last. */
  touch(id: string, at: { updatedAt: string; expiresAt: string }, author: NoteProposalAuthorRow): boolean {
    return (
      this.touchStmt.run({
        id,
        updated_at: at.updatedAt,
        expires_at: at.expiresAt,
        token_name: author.tokenName,
        session_id: author.sessionId,
        client_name: author.clientName,
      }).changes > 0
    );
  }

  /** Adds the line for a target, or replaces its text, keeping its id: the body is sealed against that id. */
  upsertLine(proposalId: string, field: string, text: string): void {
    const existing = this.findLineStmt.get(proposalId, field) as { id: string } | undefined;
    if (existing) {
      this.replaceLineStmt.run(this.cipher.seal('agent_note_proposal_lines', 'body', existing.id, text), existing.id);
      return;
    }
    const id = randomUUID();
    this.insertLineStmt.run({
      id,
      proposal_id: proposalId,
      field_path: field,
      body: this.cipher.seal('agent_note_proposal_lines', 'body', id, text),
    });
  }

  /** A Proposal's lines by field path, text opened. A line whose cell cannot be opened reads with no text. */
  lines(proposalId: string): StoredNoteLine[] {
    return (this.linesStmt.all(proposalId) as LineDbRow[]).map((row) => ({
      id: row.id,
      proposalId: row.proposal_id,
      field: row.field_path,
      text: openListedCell(this.cipher, this.log, 'agent_note_proposal_lines', 'body', row.id, row.body),
      status: row.status,
      noteId: row.note_id,
    }));
  }

  setLineStatus(lineId: string, status: AgentNoteLineStatus, noteId: string | null): void {
    this.setLineStmt.run(status, noteId, lineId);
  }

  /**
   * Moves a Proposal to `to` when its status is one of `from`. `decidedAt` is
   * the decision time, or null for a move between the open statuses. True
   * when the row moved.
   */
  setStatus(id: string, from: readonly AgentNoteProposalStatus[], to: AgentNoteProposalStatus, decidedAt: string | null): boolean {
    const placeholders = from.map(() => '?').join(', ');
    const stmt = this.db.prepare(`UPDATE agent_note_proposals SET status = ?, decided_at = ? WHERE id = ? AND status IN (${placeholders})`);
    return stmt.run(to, decidedAt, id, ...from).changes > 0;
  }

  /** Expires every open Proposal whose time is up at `now`. Returns how many. */
  expireDue(now: string): number {
    return this.expireDueStmt.run(now, now).changes;
  }

  /** Deletes Proposals decided or expired more than `days` days ago, with their lines. Open ones are never deleted. */
  deleteDecidedOlderThan(days: number): number {
    return this.transaction(() => {
      this.deleteDecidedLinesStmt.run(days);
      return this.deleteDecidedStmt.run(days).changes;
    });
  }

  /**
   * Newest first on `(created_at, id)`. The open listing is never cut: Needs you and the badge treat it as
   * complete, and it is bounded by the per-Agent cap of open Proposals. Decided history stops at `NOTE_PROPOSAL_LIST_MAX`.
   */
  list(query: AgentNoteProposalsQuery): StoredNoteProposal[] {
    const clauses: string[] = [];
    // SQLite reads a negative LIMIT as no limit.
    const params: Record<string, string | number> = { limit: query.status === 'open' ? -1 : NOTE_PROPOSAL_LIST_MAX };
    if (query.status === 'open') clauses.push(OPEN_SQL);
    else if (query.status === 'decided') clauses.push(`status NOT IN ('pending', 'later')`);
    if (query.sessionId !== undefined) {
      clauses.push('session_id = @sessionId');
      params.sessionId = query.sessionId;
    }
    if (query.tokenId !== undefined) {
      clauses.push('token_id = @tokenId');
      params.tokenId = query.tokenId;
    }
    const where = clauses.length === 0 ? '' : `WHERE ${clauses.join(' AND ')}`;
    let stmt = this.listStmts.get(where);
    if (!stmt) {
      stmt = this.db.prepare(`SELECT * FROM agent_note_proposals ${where} ORDER BY created_at DESC, id DESC LIMIT @limit`);
      this.listStmts.set(where, stmt);
    }
    return (stmt.all(params) as ProposalDbRow[]).map(toStored);
  }
}

function toStored(row: ProposalDbRow): StoredNoteProposal {
  return {
    id: row.id,
    status: row.status,
    connectionId: row.connection_id,
    connectionName: row.connection_name,
    dbName: row.db_name,
    collection: row.collection,
    tokenId: row.token_id,
    tokenName: row.token_name,
    sessionId: row.session_id,
    clientName: row.client_name,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    decidedAt: row.decided_at,
    expiresAt: row.expires_at,
  };
}
