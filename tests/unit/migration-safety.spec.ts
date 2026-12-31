import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import {
  DELIBERATE_REMOVALS,
  MigrationCopyError,
  MigrationFailedError,
  NewerDatabaseError,
  findLostRows,
  lostRowsMessage,
  migrationCopyName,
  openFailureText,
  parseAppVersion,
  parseCopyNames,
} from '../../electron/db/migrationSafety';
import { PrivateModeError } from '../../electron/utils/privateFs';

const DIR = path.join('/data', 'profile');
const at = (name: string) => path.join(DIR, name);

describe('findLostRows', () => {
  const before = new Map([['a', 3], ['b', 1], ['empty', 0]]);

  it('reports only tables that shrank, a missing table as 0', () => {
    expect(findLostRows(before, new Map([['a', 2], ['new', 9]]), [])).toEqual([
      { table: 'a', before: 3, after: 2 },
      { table: 'b', before: 1, after: 0 },
    ]);
  });

  it('accepts equal and larger counts', () => {
    expect(findLostRows(before, new Map([['a', 3], ['b', 5], ['empty', 0]]), [])).toEqual([]);
  });

  it('skips the declared table only', () => {
    expect(findLostRows(before, new Map(), ['a'])).toEqual([{ table: 'b', before: 1, after: 0 }]);
  });
});

it('lists every table that lost rows, with both counts', () => {
  const lost = [{ table: 'a', before: 3, after: 2 }, { table: 'b', before: 1, after: 0 }];
  expect(lostRowsMessage('030-x.sql', lost)).toBe(
    'migration 030-x.sql would lose rows: a had 3 row(s) before and 2 after; b had 1 row(s) before and 0 after',
  );
});

it('declares removals only for migrations that exist and tables they delete from or drop', () => {
  const dir = path.resolve(__dirname, '../../electron/db/migrations');
  expect(DELIBERATE_REMOVALS).toEqual({
    '007-collection-subtabs.sql': ['workspace_tabs'],
    '011-drop-preview-fields.sql': ['preview_fields'],
    '016-column-cipher.sql': ['recent_field_values'],
  });
  for (const [name, tables] of Object.entries(DELIBERATE_REMOVALS)) {
    const sql = fs.readFileSync(path.join(dir, name), 'utf8');
    for (const table of tables) expect(sql).toMatch(new RegExp(`(DELETE FROM|DROP TABLE) ${table}`));
  }
});

describe('stored records', () => {
  it('names a copy after the database file and its version, and reads the name back', () => {
    const name = migrationCopyName('latelier.db', 29, () => false);
    expect(name).toBe('latelier.db.v29.bak');
    expect(parseCopyNames(JSON.stringify([name, 'mongolab.db.v3.bak']))).toEqual([name, 'mongolab.db.v3.bak']);
  });

  it('numbers the name while it belongs to another database, and reads that name back too', () => {
    const foreign = ['latelier.db.v29.bak', 'latelier.db.v29-2.bak'];
    const name = migrationCopyName('latelier.db', 29, (n) => foreign.includes(n));
    expect(name).toBe('latelier.db.v29-3.bak');
    expect(parseCopyNames(JSON.stringify([name]))).toEqual([name]);
    expect(parseCopyNames('["latelier.db.v29-12.bak"]')).toEqual(['latelier.db.v29-12.bak']);
  });

  it.each([
    '../latelier.db.v29.bak',
    'x/latelier.db.v29.bak',
    'latelier.db',
    'latelier.db.v.bak',
    'latelier.db.v29-.bak',
    'latelier.db.v29-x.bak',
    'latelier.db.v29.bak.tmp',
    'latelierXdb.v29.bak',
    'latelier.dbXv29.bak',
    'latelier.db.v29Xbak',
    '.db.v29.bak',
  ])('never returns %s as a file to delete', (name) => {
    expect(parseCopyNames(JSON.stringify([name]))).toEqual([]);
  });

  it('ignores a damaged record', () => {
    expect(parseCopyNames('{not json')).toEqual([]);
    expect(parseCopyNames('"latelier.db.v29.bak"')).toEqual([]);
    expect(parseCopyNames('null')).toEqual([]);
    expect(parseCopyNames('[["latelier.db.v29.bak"], 1, null]')).toEqual([]);
  });

  it.each(['0.28.0', '10.20.30', '1.0.0-beta.2'])('reads app version %s', (version) => {
    expect(parseAppVersion(JSON.stringify(version))).toBe(version);
  });

  it.each(['"0.28"', '"v0.28.0"', '"0.28.0 now"', '"a.b.c"', '28', 'null', 'x"0.28.0"', '"0.28.0"x'])(
    'reads %s as no version',
    (json) => {
      expect(parseAppVersion(json)).toBeNull();
    },
  );
});

describe('openFailureText', () => {
  const MOVE = 'move these files together to a safe place';
  const text = (err: unknown) => openFailureText(err, DIR, 'latelier.db');

  it('names the newer version, says nothing changed and never advises moving the data', () => {
    const err = new NewerDatabaseError(30, 29, '0.28.0');
    expect(err.name).toBe('NewerDatabaseError');
    expect(text(err)).toBe(
      "This data was upgraded by a newer L'Atelier (0.28.0): its schema version is 30, and this version supports up to 29.\n\n" +
        "Nothing was changed. To open your data, install version 0.28.0 or later of L'Atelier.",
    );
  });

  it('points at the latest version when the newer one is unknown', () => {
    expect(text(new NewerDatabaseError(30, 29, null))).toBe(
      "This data was upgraded by a newer L'Atelier: its schema version is 30, and this version supports up to 29.\n\n" +
        "Nothing was changed. To open your data, install the latest version of L'Atelier.",
    );
  });

  it.each(['SQLITE_FULL', 'ENOSPC'])('asks for disk space when the copy failed with %s', (code) => {
    const cause = Object.assign(new Error('database or disk is full'), { code });
    const err = new MigrationCopyError(cause);
    expect(err).toMatchObject({ name: 'MigrationCopyError', cause });
    expect(text(err)).toBe(
      "L'Atelier could not copy the database before upgrading it, so the upgrade was not started: database or disk is full\n\n" +
        "Your data was not changed. The copy needs about as much free disk space as the database. Free some space, then start L'Atelier again.",
    );
  });

  it.each([Object.assign(new Error('malformed'), { code: 'SQLITE_CORRUPT' }), new Error('malformed'), 'malformed'])(
    'says how to move a possibly damaged database when the copy failed for another reason',
    (cause) => {
      const shown = text(new MigrationCopyError(cause));
      expect(shown).toContain('the upgrade was not started: malformed');
      expect(shown).toContain(MOVE);
      expect(shown).not.toContain('disk space');
    },
  );

  it('names every copy after a half-finished upgrade, oldest first, and lists them to move', () => {
    const copies = [at('latelier.db.v29.bak'), at('latelier.db.v30.bak')];
    const shown = text(new MigrationFailedError(new Error('boom'), copies));
    expect(shown).toContain(
      `boom\n\nCopies of your data from before each upgrade attempt, oldest first, are at:\n${copies.join('\n')}\n\n`,
    );
    expect(shown.split('\n').slice(-2)).toEqual(copies);
  });

  it('names the copy after a failed migration, and lists it with the files to move', () => {
    const cause = new Error('migration 030-x.sql would lose rows');
    const copy = at('latelier.db.v29.bak');
    const err = new MigrationFailedError(cause, [copy]);
    expect(err).toMatchObject({ name: 'MigrationFailedError', cause, copyPaths: [copy] });
    const shown = text(err);
    expect(shown).toContain(`migration 030-x.sql would lose rows\n\nA copy of your data from before this upgrade is at:\n${copy}`);
    expect(shown).toContain(MOVE);
    expect(shown.split('\n').slice(-4)).toEqual([at('latelier.db'), at('latelier.db-wal'), at('latelier.db-shm'), copy]);
  });

  it('does not advise moving files over a permissions problem', () => {
    const err = new PrivateModeError(DIR, 'EPERM');
    expect(text(err)).toBe(`Could not open the database.\n\n${err.message}`);
  });

  it('lists the database and its side files for any other error', () => {
    expect(text('file is not a database')).toBe(
      "Could not open the database.\n\nfile is not a database\n\nIf this keeps happening, quit L'Atelier and move these files together to a safe place, " +
        'then start it again with a new, empty database. Keep the moved files: they hold your connections.\n' +
        [at('latelier.db'), at('latelier.db-wal'), at('latelier.db-shm')].join('\n'),
    );
  });
});
