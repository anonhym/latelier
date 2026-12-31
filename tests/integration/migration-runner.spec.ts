import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, afterEach } from 'vitest';
import BetterSqlite3 from 'better-sqlite3';
import { runMigrations } from '../../electron/db/migrationRunner';
import { NewerDatabaseError } from '../../electron/db/migrationSafety';

function tmpFile(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mongolab-mig-'));
  return path.join(dir, 'test.db');
}

describe('migrationRunner', () => {
  const opened: BetterSqlite3.Database[] = [];

  afterEach(() => {
    while (opened.length) opened.pop()!.close();
  });

  it('applies migrations in order and advances schema_version', () => {
    const db = new BetterSqlite3(tmpFile());
    opened.push(db);
    const ran = runMigrations(db, [
      {
        version: 1,
        name: '001-init.sql',
        sql: `CREATE TABLE schema_version (version INTEGER NOT NULL);
              INSERT INTO schema_version (version) VALUES (0);
              CREATE TABLE t1 (x INTEGER);
              UPDATE schema_version SET version = 1;`,
      },
      {
        version: 2,
        name: '002-add.sql',
        sql: `CREATE TABLE t2 (x INTEGER);
              UPDATE schema_version SET version = 2;`,
      },
    ]);
    const v = db.prepare('SELECT version FROM schema_version').get() as { version: number };
    expect(v.version).toBe(2);
    expect(ran).toBe(2);
    expect(
      db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='t2'").get(),
    ).toBeDefined();
  });

  it('is idempotent — re-running does not throw or advance version', () => {
    const db = new BetterSqlite3(tmpFile());
    opened.push(db);
    const migs = [
      {
        version: 1,
        name: '001.sql',
        sql: `CREATE TABLE schema_version (version INTEGER NOT NULL);
              INSERT INTO schema_version (version) VALUES (0);
              UPDATE schema_version SET version = 1;`,
      },
    ];
    expect(runMigrations(db, migs)).toBe(1);
    expect(runMigrations(db, migs)).toBe(0);
    const v = db.prepare('SELECT version FROM schema_version').get() as { version: number };
    expect(v.version).toBe(1);
  });

  it('rolls back a failing migration and leaves schema_version unchanged', () => {
    const db = new BetterSqlite3(tmpFile());
    opened.push(db);
    runMigrations(db, [
      {
        version: 1,
        name: '001.sql',
        sql: `CREATE TABLE schema_version (version INTEGER NOT NULL);
              INSERT INTO schema_version (version) VALUES (0);
              UPDATE schema_version SET version = 1;`,
      },
    ]);
    expect(() =>
      runMigrations(db, [
        {
          version: 1,
          name: '001.sql',
          sql: 'ignored because version <= current',
        },
        {
          version: 2,
          name: '002-broken.sql',
          sql: `CREATE TABLE ok (x INTEGER);
                NOT VALID SQL;`,
        },
      ]),
    ).toThrow();
    const v = db.prepare('SELECT version FROM schema_version').get() as { version: number };
    expect(v.version).toBe(1);
    expect(
      db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='ok'").get(),
      'partial migration must be rolled back',
    ).toBeUndefined();
  });

  it('fails loudly if a migration does not advance schema_version', () => {
    const db = new BetterSqlite3(tmpFile());
    opened.push(db);
    expect(() =>
      runMigrations(db, [
        {
          version: 1,
          name: '001.sql',
          sql: `CREATE TABLE schema_version (version INTEGER NOT NULL);
                INSERT INTO schema_version (version) VALUES (0);
                -- forgot to UPDATE schema_version
                CREATE TABLE x (y INTEGER);`,
        },
      ]),
    ).toThrow(/did not advance/);
  });

  describe('version sequence and foreign keys', () => {
    const base = `CREATE TABLE schema_version (version INTEGER NOT NULL);
      INSERT INTO schema_version (version) VALUES (0);
      CREATE TABLE parent (id INTEGER PRIMARY KEY);
      CREATE TABLE child (id INTEGER PRIMARY KEY, pid INTEGER REFERENCES parent(id));
      UPDATE schema_version SET version = 1;`;
    const open = (): BetterSqlite3.Database => {
      const db = new BetterSqlite3(tmpFile());
      opened.push(db);
      return db;
    };

    it('rejects two migrations sharing a version, naming both files', () => {
      const db = open();
      expect(() =>
        runMigrations(db, [
          { version: 1, name: '001-a.sql', sql: base },
          { version: 1, name: '001-b.sql', sql: 'SELECT 1;' },
        ]),
      ).toThrow(/duplicate migration version 1: 001-a\.sql, 001-b\.sql/);
    });

    it('rejects a gap, naming the file and the expected version', () => {
      const db = open();
      expect(() =>
        runMigrations(db, [
          { version: 1, name: '001-a.sql', sql: base },
          { version: 3, name: '003-c.sql', sql: 'SELECT 1;' },
        ]),
      ).toThrow(/gap: expected 2, found 3 \(003-c\.sql\)/);
    });

    it('rolls back a migration that introduces a foreign key violation', () => {
      const db = open();
      runMigrations(db, [{ version: 1, name: '001-a.sql', sql: base }]);
      const bad = {
        version: 2,
        name: '002-bad.sql',
        sql: `INSERT INTO child (id, pid) VALUES (1, 99);
              UPDATE schema_version SET version = 2;`,
      };
      expect(() => runMigrations(db, [{ version: 1, name: '001-a.sql', sql: base }, bad])).toThrow(
        /migration 002-bad\.sql introduced 1 foreign key violation/,
      );
      expect((db.prepare('SELECT version FROM schema_version').get() as { version: number }).version).toBe(1);
      expect(db.prepare('SELECT count(*) AS n FROM child').get()).toEqual({ n: 0 });
    });

    it('still boots when orphans already existed before the migration', () => {
      const db = open();
      const first = { version: 1, name: '001-a.sql', sql: base };
      runMigrations(db, [first]);
      db.pragma('foreign_keys = OFF');
      db.exec('INSERT INTO child (id, pid) VALUES (1, 99)');
      db.pragma('foreign_keys = ON');
      const ran = runMigrations(db, [
        first,
        { version: 2, name: '002-ok.sql', sql: 'UPDATE schema_version SET version = 2;' },
      ]);
      expect(ran).toBe(1);
    });
  });

  describe('row counts', () => {
    const base = {
      version: 1,
      name: '001-a.sql',
      sql: `CREATE TABLE schema_version (version INTEGER NOT NULL);
        INSERT INTO schema_version (version) VALUES (0);
        CREATE TABLE items (id INTEGER PRIMARY KEY, v TEXT);
        CREATE TABLE "odd ""name" (id INTEGER PRIMARY KEY AUTOINCREMENT);
        INSERT INTO items (v) VALUES ('a'), (NULL), ('c');
        INSERT INTO "odd ""name" (id) VALUES (1);
        UPDATE schema_version SET version = 1;`,
    };
    const rebuild = (where: string) => ({
      version: 2,
      name: '002-rebuild.sql',
      sql: `CREATE TABLE items_new (id INTEGER PRIMARY KEY, v TEXT);
        INSERT INTO items_new SELECT id, v FROM items ${where};
        DROP TABLE items;
        ALTER TABLE items_new RENAME TO items;
        UPDATE schema_version SET version = 2;`,
    });
    const seeded = (): BetterSqlite3.Database => {
      const db = new BetterSqlite3(tmpFile());
      opened.push(db);
      runMigrations(db, [base]);
      return db;
    };
    const rows = (db: BetterSqlite3.Database) => db.prepare('SELECT v FROM items ORDER BY id').pluck().all();

    it('rolls back a rebuild that drops a row, naming the table and both counts', () => {
      const db = seeded();
      expect(() => runMigrations(db, [base, rebuild('WHERE v IS NOT NULL')])).toThrow(
        'migration 002-rebuild.sql would lose rows: items had 3 row(s) before and 2 after',
      );
      expect(rows(db)).toEqual(['a', null, 'c']);
      expect(db.prepare('SELECT version FROM schema_version').pluck().get()).toBe(1);
    });

    it('accepts a rebuild that keeps every row', () => {
      const db = seeded();
      expect(runMigrations(db, [base, rebuild('')])).toBe(1);
      expect(rows(db)).toEqual(['a', null, 'c']);
    });

    it('accepts a removal declared for that table, and still catches one in another table', () => {
      const lossy = rebuild('WHERE v IS NOT NULL');
      expect(runMigrations(seeded(), [base, lossy], { removals: { '002-rebuild.sql': ['items'] } })).toBe(1);
      const both = { ...lossy, sql: `DROP TABLE "odd ""name"; ${lossy.sql}` };
      expect(() => runMigrations(seeded(), [base, both], { removals: { '002-rebuild.sql': ['items'] } })).toThrow(
        /would lose rows: odd "name had 1 row\(s\) before and 0 after$/,
      );
    });

    it('names the lost rows rather than the foreign keys they break', () => {
      const db = seeded();
      const child = {
        version: 2,
        name: '002-child.sql',
        sql: `CREATE TABLE child (pid INTEGER REFERENCES items(id));
          INSERT INTO child VALUES (2);
          UPDATE schema_version SET version = 2;`,
      };
      const lossy = { ...rebuild('WHERE v IS NOT NULL'), version: 3, name: '003-rebuild.sql' };
      expect(() => runMigrations(db, [base, child, lossy])).toThrow(/would lose rows: items/);
    });
  });

  it('refuses a database a newer app migrated', () => {
    const db = new BetterSqlite3(tmpFile());
    opened.push(db);
    const init = {
      version: 1,
      name: '001.sql',
      sql: 'CREATE TABLE schema_version (version INTEGER NOT NULL); INSERT INTO schema_version VALUES (1);',
    };
    runMigrations(db, [init]);
    db.exec('UPDATE schema_version SET version = 2');
    expect(() => runMigrations(db, [init])).toThrow(NewerDatabaseError);
  });
});
