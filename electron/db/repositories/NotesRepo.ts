import type { Database } from 'better-sqlite3';
import type { Note, NoteAuthorKind, SettingOwner, UnreadableUnreviewed } from '@shared/types';
import { ConflictError, NotFoundError } from '../../errors.ts';
import type { Logger } from '../../log.ts';
import type { ColumnCipher } from '../columnCipher.ts';
import { isForeignKeyConstraintError, isUniqueConstraintError } from '../sqliteErrors.ts';
import { withTransaction } from '../sqlite.ts';
import { openListedCell } from './listedCell.ts';
import { columnsOwner, ownerColumns } from './settingOwner.ts';

interface NoteRow {
  id: string;
  connection_id: string | null;
  family_id: string | null;
  db_name: string;
  collection: string;
  field_path: string;
  body: Buffer | null;
  hidden: 0 | 1;
  reviewed: 0 | 1;
  author_kind: NoteAuthorKind;
  author_token_id: string | null;
  author_name: string | null;
  created_at: string;
  updated_at: string;
}

/** What a row says: some text, or nothing because it hides a shared Note on one Connection. */
export type NoteContent = { text: string } | { hidden: true };

/**
 * Who wrote a row, and whether the user has seen it. The table ties these
 * four together (an Agent's token goes with `author_kind = 'agent'`, an
 * Unreviewed Note is always an Agent's), so every write takes them as one.
 */
export interface NoteAuthor {
  reviewed: boolean;
  authorKind: NoteAuthorKind;
  authorTokenId: string | null;
  authorName: string | null;
}

export interface NoteInsert {
  id: string;
  owner: SettingOwner;
  dbName: string;
  collection: string;
  field: string;
  content: NoteContent;
  author: NoteAuthor;
  createdAt: string;
  updatedAt: string;
}

/** A rewrite of a row's content and author, together, as the table's CHECKs need. */
export interface NoteRewrite {
  content: NoteContent;
  author: NoteAuthor;
  updatedAt: string;
}

/** Where a Note sits: its owner and its target. Read without opening the text. */
export interface NoteLocation {
  id: string;
  owner: SettingOwner;
  dbName: string;
  collection: string;
  field: string;
}

export interface NotesFilter {
  /** Alone: the Database's Note and every Note under it. */
  dbName?: string;
  /** With `dbName`: that Collection's Note and its field Notes, not the Database's. */
  collection?: string;
}

function contentColumns(
  cipher: ColumnCipher,
  id: string,
  content: NoteContent,
): { body: Buffer | null; hidden: 0 | 1 } {
  if ('hidden' in content) return { body: null, hidden: 1 };
  return { body: cipher.seal('notes', 'body', id, content.text), hidden: 0 };
}

/**
 * Notes (X31 §2). A Note's text is sealed against the row's own id, so a copy
 * is always a fresh seal under the copy's id, never the blob. A hidden
 * Override has no text and no cell; it is never passed to the cipher.
 */
export class NotesRepo {
  private db: Database;
  private cipher: ColumnCipher;
  private log: Pick<Logger, 'warn'> | undefined;

  constructor(db: Database, cipher: ColumnCipher, log?: Pick<Logger, 'warn'>) {
    this.db = db;
    this.cipher = cipher;
    this.log = log;
  }

  /** Runs `fn` in one SQLite transaction; it must stay synchronous. Nested calls join the outer one. */
  transaction<T>(fn: () => T): T {
    return withTransaction(this.db, fn);
  }

  insert(row: NoteInsert): Note {
    const { owner, content, author } = row;
    try {
      this.db
        .prepare(
          `INSERT INTO notes
             (id, connection_id, family_id, db_name, collection, field_path, body, hidden, reviewed,
              author_kind, author_token_id, author_name, created_at, updated_at)
           VALUES
             (@id, @connection_id, @family_id, @db_name, @collection, @field_path, @body, @hidden, @reviewed,
              @author_kind, @author_token_id, @author_name, @created_at, @updated_at)`,
        )
        .run({
          id: row.id,
          ...ownerColumns(owner),
          db_name: row.dbName,
          collection: row.collection,
          field_path: row.field,
          ...contentColumns(this.cipher, row.id, content),
          reviewed: author.reviewed ? 1 : 0,
          author_kind: author.authorKind,
          author_token_id: author.authorTokenId,
          author_name: author.authorName,
          created_at: row.createdAt,
          updated_at: row.updatedAt,
        });
    } catch (err) {
      if (isUniqueConstraintError(err)) {
        throw new ConflictError(
          `a note for ${row.dbName}.${row.collection}.${row.field} already exists for this owner`,
          { field: 'target' },
        );
      }
      if (isForeignKeyConstraintError(err)) {
        // The owner is the only foreign key the caller controls.
        throw new NotFoundError(
          'connectionId' in owner
            ? `connection ${owner.connectionId} not found`
            : `family ${owner.familyId} not found`,
        );
      }
      throw err;
    }
    return this.findByIdOrThrow(row.id);
  }

  /** Rewrites the text (or hides it) and the author in one statement, so the row never holds a combination the table refuses. */
  rewrite(id: string, patch: NoteRewrite): Note {
    const { content, author } = patch;
    const info = this.db
      .prepare(
        `UPDATE notes SET body = @body, hidden = @hidden, reviewed = @reviewed, author_kind = @author_kind,
           author_token_id = @author_token_id, author_name = @author_name, updated_at = @updated_at
         WHERE id = @id`,
      )
      .run({
        id,
        ...contentColumns(this.cipher, id, content),
        reviewed: author.reviewed ? 1 : 0,
        author_kind: author.authorKind,
        author_token_id: author.authorTokenId,
        author_name: author.authorName,
        updated_at: patch.updatedAt,
      });
    if (info.changes === 0) throw new NotFoundError(`note ${id} not found`);
    return this.findByIdOrThrow(id);
  }

  /**
   * Marks a Note as seen by the user. The Agent stays its author. The mark goes
   * on only when the row still carries the `updatedAt` the user was shown: an
   * Agent that replaced its own Unreviewed Note meanwhile keeps the replacement
   * unreviewed, because the user never saw that text.
   */
  markReviewed(id: string, seenUpdatedAt: string, updatedAt: string): Note {
    const info = this.db
      .prepare('UPDATE notes SET reviewed = 1, updated_at = ? WHERE id = ? AND updated_at = ?')
      .run(updatedAt, id, seenUpdatedAt);
    if (info.changes === 0) {
      if (this.db.prepare('SELECT 1 FROM notes WHERE id = ?').get(id) === undefined) {
        throw new NotFoundError(`note ${id} not found`);
      }
      throw new ConflictError(`note ${id} changed since it was shown`, { reason: 'changed' });
    }
    return this.findByIdOrThrow(id);
  }

  findById(id: string): Note | null {
    const row = this.db.prepare('SELECT * FROM notes WHERE id = ?').get(id) as NoteRow | undefined;
    return row ? this.toNote(row) : null;
  }

  findByIdOrThrow(id: string): Note {
    const note = this.findById(id);
    if (!note) throw new NotFoundError(`note ${id} not found`);
    return note;
  }

  findByTarget(owner: SettingOwner, dbName: string, collection: string, field: string): Note | null {
    const row = this.db
      .prepare(
        `SELECT * FROM notes
         WHERE connection_id IS @connection_id AND family_id IS @family_id
           AND db_name = @db_name AND collection = @collection AND field_path = @field_path`,
      )
      .get({ ...ownerColumns(owner), db_name: dbName, collection, field_path: field }) as NoteRow | undefined;
    return row ? this.toNote(row) : null;
  }

  /**
   * The id of the owner's row for a target, without opening its text, so a row
   * whose cell cannot be decrypted is still found, and can be replaced or deleted.
   */
  findIdByTarget(owner: SettingOwner, dbName: string, collection: string, field: string): string | null {
    const row = this.db
      .prepare(
        `SELECT id FROM notes
         WHERE connection_id IS @connection_id AND family_id IS @family_id
           AND db_name = @db_name AND collection = @collection AND field_path = @field_path`,
      )
      .get({ ...ownerColumns(owner), db_name: dbName, collection, field_path: field }) as { id: string } | undefined;
    return row?.id ?? null;
  }

  /** Where a row sits, without opening its text; `null` when there is no such row. */
  locate(id: string): NoteLocation | null {
    const row = this.db.prepare('SELECT * FROM notes WHERE id = ?').get(id) as NoteRow | undefined;
    return row ? this.locationOf(row) : null;
  }

  /** Where every row of an owner sits, hidden and unreadable ones included. */
  locateByOwner(owner: SettingOwner): NoteLocation[] {
    const rows = this.db
      .prepare('SELECT * FROM notes WHERE connection_id IS @connection_id AND family_id IS @family_id')
      .all(ownerColumns(owner)) as NoteRow[];
    return rows.map((row) => this.locationOf(row));
  }

  /** Where every Unreviewed Note of one Agent sits, without opening the text. */
  locateUnreviewedByToken(tokenId: string): NoteLocation[] {
    const rows = this.db
      .prepare('SELECT * FROM notes WHERE reviewed = 0 AND author_token_id = ?')
      .all(tokenId) as NoteRow[];
    return rows.map((row) => this.locationOf(row));
  }

  /**
   * Deletes the hidden Overrides that Connections of a Family hold on one
   * target, and returns the Connections that held them. A hidden row only
   * means something while a shared Note sits under it.
   */
  deleteHiddenOverridesOf(familyId: string, dbName: string, collection: string, field: string): string[] {
    const rows = this.db
      .prepare(
        `SELECT id, connection_id FROM notes
         WHERE hidden = 1 AND db_name = ? AND collection = ? AND field_path = ?
           AND connection_id IN (SELECT id FROM connections WHERE family_id = ?)`,
      )
      .all(dbName, collection, field, familyId) as { id: string; connection_id: string }[];
    const drop = this.db.prepare('DELETE FROM notes WHERE id = ?');
    for (const row of rows) drop.run(row.id);
    return rows.map((row) => row.connection_id);
  }

  /** Deletes every hidden Override of a Connection. Returns how many. */
  deleteHiddenByConnection(connectionId: string): number {
    return this.db
      .prepare('DELETE FROM notes WHERE hidden = 1 AND connection_id = ?')
      .run(connectionId).changes;
  }

  /** An owner's Notes, text opened; a row that cannot be decrypted is skipped with a warning. */
  listByOwner(owner: SettingOwner, filter: NotesFilter = {}): Note[] {
    const where = ['connection_id IS @connection_id', 'family_id IS @family_id'];
    const params: Record<string, string | null> = { ...ownerColumns(owner) };
    if (filter.dbName !== undefined) {
      where.push('db_name = @db_name');
      params.db_name = filter.dbName;
      if (filter.collection !== undefined) {
        where.push('collection = @collection');
        params.collection = filter.collection;
      }
    }
    const rows = this.db
      .prepare(`SELECT * FROM notes WHERE ${where.join(' AND ')} ORDER BY db_name, collection, field_path`)
      .all(params) as NoteRow[];
    return this.openRows(rows);
  }

  /** Every owner's Unreviewed Notes, or one Agent's. Oldest first. */
  listUnreviewed(tokenId?: string): Note[] {
    return this.listUnreviewedReport(tokenId).notes;
  }

  /**
   * The Unreviewed Notes whose text opens, and per Agent how many more are
   * stored but cannot be opened. The user can delete those with the rest, so
   * the count they confirm must include them.
   */
  listUnreviewedReport(tokenId?: string): { notes: Note[]; unreadable: UnreadableUnreviewed[] } {
    const rows = (
      tokenId === undefined
        ? this.db.prepare('SELECT * FROM notes WHERE reviewed = 0 ORDER BY updated_at, id').all()
        : this.db
            .prepare('SELECT * FROM notes WHERE reviewed = 0 AND author_token_id = ? ORDER BY updated_at, id')
            .all(tokenId)
    ) as NoteRow[];
    const notes = this.openRows(rows);
    const opened = new Set(notes.map((n) => n.id));
    const perToken = new Map<string, number>();
    for (const row of rows) {
      if (opened.has(row.id) || row.author_token_id === null) continue;
      perToken.set(row.author_token_id, (perToken.get(row.author_token_id) ?? 0) + 1);
    }
    const unreadable = [...perToken].map(([token, count]) => ({ tokenId: token, count }));
    unreadable.sort((a, b) => a.tokenId.localeCompare(b.tokenId));
    return { notes, unreadable };
  }

  countUnreviewedByToken(tokenId: string): number {
    const row = this.db
      .prepare('SELECT COUNT(*) AS n FROM notes WHERE reviewed = 0 AND author_token_id = ?')
      .get(tokenId) as { n: number };
    return row.n;
  }

  /** Deletes every Unreviewed Note an Agent saved; a reviewed one it wrote stays. Returns how many. */
  deleteUnreviewedByToken(tokenId: string): number {
    return this.db
      .prepare('DELETE FROM notes WHERE reviewed = 0 AND author_token_id = ?')
      .run(tokenId).changes;
  }

  deleteById(id: string): number {
    return this.db.prepare('DELETE FROM notes WHERE id = ?').run(id).changes;
  }

  connectionExists(connectionId: string): boolean {
    return this.db.prepare('SELECT 1 FROM connections WHERE id = ?').get(connectionId) !== undefined;
  }

  familyExists(familyId: string): boolean {
    return this.db.prepare('SELECT 1 FROM connection_families WHERE id = ?').get(familyId) !== undefined;
  }

  /** The Family a Connection belongs to, or `null` when it has none or does not exist. */
  familyIdOfConnection(connectionId: string): string | null {
    const row = this.db
      .prepare('SELECT family_id FROM connections WHERE id = ?')
      .get(connectionId) as { family_id: string | null } | undefined;
    return row?.family_id ?? null;
  }

  private locationOf(row: NoteRow): NoteLocation {
    return {
      id: row.id,
      owner: columnsOwner(row, `note ${row.id}`),
      dbName: row.db_name,
      collection: row.collection,
      field: row.field_path,
    };
  }

  private openRows(rows: NoteRow[]): Note[] {
    const notes: Note[] = [];
    for (const row of rows) {
      const text = this.openText(row, true);
      if (text !== null) notes.push(this.rowToNote(row, text));
    }
    return notes;
  }

  private toNote(row: NoteRow): Note {
    return this.rowToNote(row, this.openText(row, false) ?? '');
  }

  /** A hidden row has no cell. A listed cell that cannot be opened is `null`; a single read throws instead. */
  private openText(row: NoteRow, listed: boolean): string | null {
    if (row.body === null) return '';
    return listed
      ? openListedCell(this.cipher, this.log, 'notes', 'body', row.id, row.body)
      : this.cipher.open('notes', 'body', row.id, row.body);
  }

  private rowToNote(row: NoteRow, text: string): Note {
    return {
      id: row.id,
      owner: columnsOwner(row, `note ${row.id}`),
      dbName: row.db_name,
      collection: row.collection,
      field: row.field_path,
      text,
      hidden: row.hidden === 1,
      reviewed: row.reviewed === 1,
      authorKind: row.author_kind,
      authorTokenId: row.author_token_id,
      authorName: row.author_name,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
}
