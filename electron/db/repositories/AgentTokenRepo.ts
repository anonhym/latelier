import type { Database, Statement } from 'better-sqlite3';
import { ConflictError } from '../../errors.ts';
import { isUniqueConstraintError } from '../sqliteErrors.ts';

export interface AgentTokenRow {
  id: string;
  name: string;
  token_hash: string;
  created_at: string;
  last_used_at: string | null;
  /** "Save Notes without asking" (X31 §6.1). The insert leaves it to the column's default, 0. */
  save_notes_unreviewed?: 0 | 1;
}

/** Named Agent Tokens, by hash only: the plaintext token never reaches this class. */
export class AgentTokenRepo {
  private insertStmt: Statement;
  private updateHashStmt: Statement<[string, string]>;
  private deleteStmt: Statement<[string]>;
  private findByIdStmt: Statement<[string]>;
  private listStmt: Statement;
  private touchStmt: Statement<[string, string]>;
  private renameStmt: Statement<[string, string]>;
  private noteTrustStmt: Statement<[0 | 1, string]>;

  constructor(db: Database) {
    this.insertStmt = db.prepare(
      `INSERT INTO agent_tokens (id, name, token_hash, created_at, last_used_at)
       VALUES (@id, @name, @token_hash, @created_at, @last_used_at)`,
    );
    this.updateHashStmt = db.prepare('UPDATE agent_tokens SET token_hash = ?, last_used_at = NULL WHERE id = ?');
    this.deleteStmt = db.prepare('DELETE FROM agent_tokens WHERE id = ?');
    this.findByIdStmt = db.prepare('SELECT * FROM agent_tokens WHERE id = ?');
    this.listStmt = db.prepare('SELECT * FROM agent_tokens ORDER BY created_at ASC, rowid ASC');
    this.touchStmt = db.prepare('UPDATE agent_tokens SET last_used_at = ? WHERE id = ?');
    this.renameStmt = db.prepare('UPDATE agent_tokens SET name = ? WHERE id = ?');
    this.noteTrustStmt = db.prepare('UPDATE agent_tokens SET save_notes_unreviewed = ? WHERE id = ?');
  }

  insert(row: AgentTokenRow): void {
    try {
      this.insertStmt.run(row);
    } catch (err) {
      // token_hash is UNIQUE: only a hash collision (or a repeated hash) lands here.
      if (isUniqueConstraintError(err)) throw new ConflictError('token already exists');
      throw err;
    }
  }

  /** Replaces the hash, so the old token stops matching at once. Returns whether a row matched. */
  replaceHash(id: string, tokenHash: string): boolean {
    return this.updateHashStmt.run(tokenHash, id).changes > 0;
  }

  deleteById(id: string): boolean {
    return this.deleteStmt.run(id).changes > 0;
  }

  findById(id: string): AgentTokenRow | null {
    return (this.findByIdStmt.get(id) as AgentTokenRow | undefined) ?? null;
  }

  list(): AgentTokenRow[] {
    return this.listStmt.all() as AgentTokenRow[];
  }

  /** Renames the Agent. The Read Log and session rows keep the name they were written with. Returns whether a row matched. */
  rename(id: string, name: string): boolean {
    return this.renameStmt.run(name, id).changes > 0;
  }

  /**
   * "Save Notes without asking". Only `AgentAccessService.setNoteTrust` calls
   * it, after main's own dialog when turning it on. Returns whether a row matched.
   */
  setSaveNotesUnreviewed(id: string, on: boolean): boolean {
    return this.noteTrustStmt.run(on ? 1 : 0, id).changes > 0;
  }

  touchLastUsed(id: string, at: string): void {
    this.touchStmt.run(at, id);
  }
}
