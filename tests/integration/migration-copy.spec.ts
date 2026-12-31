import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeDatabase, openDatabase, removeMigrationCopies, resetDatabaseInPlace } from '../../electron/db/sqlite';
import { MigrationCopyError, MigrationFailedError, NewerDatabaseError } from '../../electron/db/migrationSafety';
import type { Migration } from '../../electron/db/migrationRunner';
import { insertConnectionRow, latestMigrationVersion, loadMigrationsFromDisk } from '../helpers/db';

const LAST = latestMigrationVersion();
const shipped = loadMigrationsFromDisk();
const extra = (offset: number, body: string): Migration => ({
  version: LAST + offset,
  name: `${LAST + offset}-extra.sql`,
  sql: `${body} UPDATE schema_version SET version = ${LAST + offset};`,
});
const good = extra(1, 'CREATE TABLE extra_one (x);');
const failing = extra(2, 'NOT VALID SQL;');

describe('opening a database across app versions', () => {
  let dir: string;
  const log = { info: vi.fn(), warn: vi.fn() };
  const file = (name: string) => path.join(dir, name);
  const copyName = (version: number) => `latelier.db.v${version}.bak`;
  const copies = () => fs.readdirSync(dir).filter((n) => n.includes('.bak')).sort((a, b) => a.localeCompare(b));

  /** One boot: opens, runs `during`, then does what main does once it is ready. */
  function boot(migrations: Migration[], during: (db: BetterSqlite3.Database) => void = () => {}, appVersion = '1.0.0'): void {
    let migrated = false;
    const db = openDatabase({ userDataDir: dir, migrations, log, appVersion, onMigrated: () => (migrated = true) });
    try {
      during(db);
      if (!migrated) removeMigrationCopies(db, dir, log);
    } finally {
      closeDatabase(db);
    }
  }

  function connectionIds(name: string): unknown[] {
    const db = new BetterSqlite3(file(name), { readonly: true });
    try {
      return db.prepare('SELECT id FROM connections ORDER BY id').pluck().all();
    } finally {
      db.close();
    }
  }

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-copy-'));
    log.info.mockClear();
    log.warn.mockClear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  describe('a copy before migrating', () => {
    it('is made for an upgrade, is owner-only, and goes after the next successful boot', () => {
      boot(shipped, (db) => insertConnectionRow(db, 'c1'));
      expect(copies()).toEqual([]);

      boot([...shipped, good]);
      expect(copies()).toEqual([copyName(LAST)]);
      expect(connectionIds(copyName(LAST))).toEqual(['c1']);
      if (process.platform !== 'win32') expect(fs.statSync(file(copyName(LAST))).mode & 0o777).toBe(0o600);

      boot([...shipped, good]);
      expect(copies()).toEqual([]);
      expect(connectionIds('latelier.db')).toEqual(['c1']);
      expect(log.warn).not.toHaveBeenCalled();
    });

    it('is written before the first migration runs', () => {
      boot(shipped);
      const realExec = BetterSqlite3.prototype.exec;
      let seen: string[] | null = null;
      vi.spyOn(BetterSqlite3.prototype, 'exec').mockImplementation(function (this: BetterSqlite3.Database, sql: string) {
        if (sql === good.sql) seen = copies();
        return realExec.call(this, sql);
      });
      boot([...shipped, good]);
      expect(seen).toEqual([copyName(LAST)]);
    });

    it('is named by the error when a migration fails, and survives a half-finished upgrade', () => {
      boot(shipped, (db) => insertConnectionRow(db, 'c1'));
      const upgrade = () => boot([...shipped, good, failing]);

      expect(upgrade).toThrow(MigrationFailedError);
      expect(copies()).toEqual([copyName(LAST)]);
      // The first new migration has committed, so the retry copies that state
      // under its own name and leaves the original copy alone.
      expect(upgrade).toThrow(`oldest first, are at:\n${file(copyName(LAST))}\n${file(copyName(LAST + 1))}`);
      expect(copies()).toEqual([copyName(LAST), copyName(LAST + 1)]);

      const fixed = extra(2, 'CREATE TABLE extra_two (x);');
      boot([...shipped, good, fixed]);
      expect(copies()).toHaveLength(2);
      boot([...shipped, good, fixed]);
      expect(copies()).toEqual([]);
    });

    it('is replaced when the same version is upgraded again', () => {
      boot(shipped, (db) => insertConnectionRow(db, 'c1'));
      const broken = extra(1, 'NOT VALID SQL;');
      expect(() => boot([...shipped, broken])).toThrow(MigrationFailedError);
      // Back on the old version, which still works, until the fixed release.
      const old = new BetterSqlite3(file('latelier.db'));
      insertConnectionRow(old, 'c2');
      old.close();
      fs.writeFileSync(file(`${copyName(LAST)}.tmp`), 'left by a crash');

      boot([...shipped, good]);
      expect(copies()).toEqual([copyName(LAST)]);
      expect(connectionIds(copyName(LAST))).toEqual(['c1', 'c2']);
    });

    it('is neither deleted nor replaced by a new, empty database started in the same folder', () => {
      boot(shipped, (db) => insertConnectionRow(db, 'c1'));
      expect(() => boot([...shipped, failing].map((m, i) => ({ ...m, version: i + 1 })))).toThrow(MigrationFailedError);
      fs.rmSync(file('latelier.db'));
      boot(shipped);
      boot(shipped);
      expect(connectionIds(copyName(LAST))).toEqual(['c1']);

      // Nor replaced when that new database is upgraded from the same version.
      boot([...shipped, good]);
      expect(copies()).toEqual([`latelier.db.v${LAST}-2.bak`, copyName(LAST)]);
      expect(connectionIds(copyName(LAST))).toEqual(['c1']);
      boot([...shipped, good]);
      expect(copies()).toEqual([copyName(LAST)]);
    });

    it('is recorded before it appears, and a missing copy is not named', () => {
      boot(shipped);
      const upgrade = () => boot([...shipped, good, failing]);
      const recorded = () => {
        const db = new BetterSqlite3(file('latelier.db'), { readonly: true });
        try {
          return db.prepare("SELECT value_json FROM app_state WHERE key = 'db.migrationCopies'").pluck().get();
        } finally {
          db.close();
        }
      };
      vi.spyOn(fs, 'renameSync').mockImplementation(() => {
        throw new Error('crashed here');
      });
      expect(upgrade).toThrow(MigrationCopyError);
      vi.restoreAllMocks();
      expect(copies()).toEqual([]);
      expect(recorded()).toBe(JSON.stringify([copyName(LAST)]));

      expect(upgrade).toThrow(MigrationFailedError);
      fs.rmSync(file(copyName(LAST)));
      expect(upgrade).toThrow(`from before this upgrade is at:\n${file(copyName(LAST + 1))}`);
    });

    it('stops the upgrade when it cannot be written', () => {
      boot(shipped);
      const realPrepare = BetterSqlite3.prototype.prepare;
      vi.spyOn(BetterSqlite3.prototype, 'prepare').mockImplementation(function (this: BetterSqlite3.Database, sql: string) {
        if (sql.startsWith('VACUUM INTO')) throw new Error('database or disk is full');
        return realPrepare.call(this, sql);
      });
      expect(() => boot([...shipped, good])).toThrow(MigrationCopyError);
      vi.restoreAllMocks();
      expect(copies()).toEqual([]);
      const db = new BetterSqlite3(file('latelier.db'), { readonly: true });
      expect(db.prepare('SELECT version FROM schema_version').pluck().get()).toBe(LAST);
      db.close();
    });

    it('stays recorded through the dev reset, so it is still deleted', () => {
      boot(shipped);
      boot([...shipped, good], (db) => resetDatabaseInPlace(db, log));
      expect(copies()).toEqual([copyName(LAST)]);
      boot([...shipped, good]);
      expect(copies()).toEqual([]);
    });

    it('stays recorded when it cannot be deleted, so the next boot tries again', () => {
      boot(shipped);
      boot([...shipped, good]);
      const rm = vi.spyOn(fs, 'rmSync').mockImplementation(() => {
        throw new Error('EBUSY');
      });
      boot([...shipped, good]);
      rm.mockRestore();
      expect(log.warn).toHaveBeenCalledWith('db', 'could not remove the copies made before migrating', { message: 'Error: EBUSY' });
      expect(copies()).toEqual([copyName(LAST)]);
      boot([...shipped, good]);
      expect(copies()).toEqual([]);
    });
  });

  describe('a database a newer app migrated', () => {
    const snapshot = () =>
      Object.fromEntries(
        fs.readdirSync(dir).sort((a, b) => a.localeCompare(b)).map((n) => [n, crypto.createHash('sha256').update(fs.readFileSync(file(n))).digest('hex')]),
      );
    const refusal = (): NewerDatabaseError => {
      try {
        closeDatabase(openDatabase({ userDataDir: dir, migrations: shipped }));
      } catch (err) {
        if (err instanceof NewerDatabaseError) return err;
        throw err;
      }
      throw new Error('the newer database was opened');
    };

    it('is refused, naming the version that migrated it, and nothing on disk changes', () => {
      boot(shipped);
      boot([...shipped, good], undefined, '9.8.7');
      const before = snapshot();

      const err = refusal();

      expect(err.migratedBy).toBe('9.8.7');
      expect(err.message).toContain(`schema version is ${LAST + 1}, and this version supports up to ${LAST}`);
      expect(snapshot()).toEqual(before);
    });

    it('names the version that left an upgrade half-finished, not the one before it', () => {
      boot(shipped, undefined, '1.0.0');
      expect(() => boot([...shipped, good, failing], undefined, '2.0.0')).toThrow(MigrationFailedError);
      expect(refusal().migratedBy).toBe('2.0.0');
    });

    it('is refused without a name when the newer app recorded none', () => {
      boot([...shipped, good]);
      const db = new BetterSqlite3(file('latelier.db'));
      db.exec("DELETE FROM app_state WHERE key = 'db.migratedBy'");
      db.close();
      expect(refusal().migratedBy).toBeNull();
    });

    it('keeps a WAL left by a crash, which is where the newer version may be', () => {
      boot(shipped);
      const crashed = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-copy-crash-'));
      try {
        const writer = new BetterSqlite3(file('latelier.db'));
        writer.pragma('wal_autocheckpoint = 0');
        writer.exec(`UPDATE schema_version SET version = ${LAST + 1}`);
        for (const suffix of ['', '-wal']) fs.copyFileSync(file(`latelier.db${suffix}`), path.join(crashed, `latelier.db${suffix}`));
        writer.close();
        fs.rmSync(dir, { recursive: true, force: true });
        fs.cpSync(crashed, dir, { recursive: true });
      } finally {
        fs.rmSync(crashed, { recursive: true, force: true });
      }
      const before = snapshot();
      expect(Object.keys(before)).toEqual(['latelier.db', 'latelier.db-wal']);

      expect(refusal()).toBeInstanceOf(NewerDatabaseError);
      expect(snapshot()).toEqual(before);
    });
  });
});
