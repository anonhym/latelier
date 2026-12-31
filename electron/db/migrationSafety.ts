import path from 'node:path';
import { PrivateModeError } from '../utils/privateFs.ts';

/**
 * Tables a merged migration removes rows from on purpose, by migration file
 * name. It is a list here, not a marker in the SQL, because merged migrations
 * are never edited. A table that is dropped or renamed counts as removed. Any
 * other table that loses rows rolls the migration back.
 */
export const DELIBERATE_REMOVALS: Readonly<Record<string, readonly string[]>> = {
  '007-collection-subtabs.sql': ['workspace_tabs'],
  '011-drop-preview-fields.sql': ['preview_fields'],
  '016-column-cipher.sql': ['recent_field_values'],
};

export interface LostRows {
  table: string;
  before: number;
  after: number;
}

/** Tables holding fewer rows after a migration than before it, a missing table counting as empty. */
export function findLostRows(
  before: ReadonlyMap<string, number>,
  after: ReadonlyMap<string, number>,
  allowed: readonly string[],
): LostRows[] {
  const lost: LostRows[] = [];
  for (const [table, count] of before) {
    const left = after.get(table) ?? 0;
    if (left < count && !allowed.includes(table)) lost.push({ table, before: count, after: left });
  }
  return lost;
}

export function lostRowsMessage(migration: string, lost: readonly LostRows[]): string {
  const tables = lost.map((l) => `${l.table} had ${l.before} row(s) before and ${l.after} after`);
  return `migration ${migration} would lose rows: ${tables.join('; ')}`;
}

/** The database was migrated past what this build knows; reading or writing it could corrupt it. */
export class NewerDatabaseError extends Error {
  /** The app version that migrated it, when that version recorded itself. */
  readonly migratedBy: string | null;

  constructor(found: number, supported: number, migratedBy: string | null) {
    super(
      `This data was upgraded by a newer L'Atelier${migratedBy === null ? '' : ` (${migratedBy})`}: ` +
        `its schema version is ${found}, and this version supports up to ${supported}.`,
    );
    this.name = 'NewerDatabaseError';
    this.migratedBy = migratedBy;
  }
}

/** The copy could not be written, so no migration was started. */
export class MigrationCopyError extends Error {
  readonly diskFull: boolean;

  constructor(cause: unknown) {
    super(
      `L'Atelier could not copy the database before upgrading it, so the upgrade was not started: ${messageOf(cause)}`,
      { cause },
    );
    this.name = 'MigrationCopyError';
    const code = cause instanceof Error && 'code' in cause ? cause.code : undefined;
    this.diskFull = code === 'SQLITE_FULL' || code === 'ENOSPC';
  }
}

export class MigrationFailedError extends Error {
  /** Oldest first. More than one after a half-finished upgrade, and only the oldest predates all of it. */
  readonly copyPaths: readonly string[];

  constructor(cause: unknown, copyPaths: readonly string[]) {
    const where =
      copyPaths.length > 1
        ? 'Copies of your data from before each upgrade attempt, oldest first, are at'
        : 'A copy of your data from before this upgrade is at';
    super(`${messageOf(cause)}\n\n${where}:\n${copyPaths.join('\n')}`, { cause });
    this.name = 'MigrationFailedError';
    this.copyPaths = copyPaths;
  }
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * The version is in the name so that a retry after a half-finished upgrade
 * (one migration committed, the next failed) does not replace the older copy.
 * `isForeign` says whether a name is taken by a copy this database did not
 * make. That may be the only copy of a database the user moved aside, so the
 * name is numbered instead of replaced.
 */
export function migrationCopyName(dbFilename: string, version: number, isForeign: (name: string) => boolean): string {
  const base = `${dbFilename}.v${version}`;
  let name = `${base}.bak`;
  for (let n = 2; isForeign(name); n++) name = `${base}-${n}.bak`;
  return name;
}

/** The copy names in a stored record. Anything else is ignored: each name returned is a file to delete. */
export function parseCopyNames(json: string): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    // A damaged record only means that a copy is kept.
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((n): n is string => typeof n === 'string' && /^\w+\.db\.v\d+(-\d+)?\.bak$/.test(n));
}

/** The app version in a stored record, or null when it does not look like one. */
export function parseAppVersion(json: string): string | null {
  const match = /^"(\d+\.\d+\.\d+[\w.-]*)"$/.exec(json);
  return match?.[1] ?? null;
}

/** What the "failed to start" dialog says when the database could not be opened. */
export function openFailureText(err: unknown, userDataDir: string, dbFilename: string): string {
  const message = messageOf(err);
  // Moving the database aside is wrong for these three: the data is healthy.
  // A copy that failed for another reason may mean a damaged database.
  if (err instanceof NewerDatabaseError) {
    const install = err.migratedBy === null ? 'the latest version' : `version ${err.migratedBy} or later`;
    return `${message}\n\nNothing was changed. To open your data, install ${install} of L'Atelier.`;
  }
  if (err instanceof MigrationCopyError && err.diskFull) {
    return `${message}\n\nYour data was not changed. The copy needs about as much free disk space as the database. Free some space, then start L'Atelier again.`;
  }
  if (err instanceof PrivateModeError) return `Could not open the database.\n\n${message}`;
  // Move, not delete: this also covers errors on a healthy database (a
  // migration that rolled back, a lock held past busy_timeout), which a later
  // start or release can open again. The side files are named too: a `-wal`
  // left behind on its own is replayed onto the new, empty database created in
  // its place. So are the copies, which belong with the database.
  const files = ['', '-wal', '-shm'].map((suffix) => path.join(userDataDir, dbFilename + suffix));
  if (err instanceof MigrationFailedError) files.push(...err.copyPaths);
  return `Could not open the database.\n\n${message}\n\nIf this keeps happening, quit L'Atelier and move these files together to a safe place, then start it again with a new, empty database. Keep the moved files: they hold your connections.\n${files.join('\n')}`;
}
