import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, afterEach } from 'vitest';
import BetterSqlite3 from 'better-sqlite3';
import { runMigrations } from '../../electron/db/migrationRunner';
import { loadMigrationsFromDisk } from '../helpers/db';

describe('migration 025: notes', () => {
  let db: BetterSqlite3.Database | null = null;
  let dir: string | null = null;

  afterEach(() => {
    db?.close();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    db = null;
    dir = null;
  });

  function open(): BetterSqlite3.Database {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mongolab-mig25-'));
    db = new BetterSqlite3(path.join(dir, 'test.db'));
    db.pragma('foreign_keys = ON');
    return db;
  }

  const upTo = (d: BetterSqlite3.Database, version: number) =>
    runMigrations(
      d,
      loadMigrationsFromDisk().filter((m) => m.version <= version),
    );

  const addConnection = (d: BetterSqlite3.Database, id: string) =>
    d
      .prepare(
        `INSERT INTO connections (id, name, connection_type, host, port, auth_mech, created_at, updated_at)
         VALUES (?, ?, 'standard', 'localhost', 27017, 'none', 'x', 'x')`,
      )
      .run(id, `Conn ${id}`);
  const addFamily = (d: BetterSqlite3.Database, id: string) =>
    d.prepare("INSERT INTO connection_families (id, name, created_at, updated_at) VALUES (?, ?, 'x', 'x')").run(id, `Fam ${id}`);

  interface NoteCols {
    id: string;
    connection_id: string | null;
    family_id: string | null;
    db_name: string;
    collection: string;
    field_path: string;
    body: Buffer | null;
    hidden: number;
    reviewed: number;
    author_kind: string;
    author_token_id: string | null;
  }
  const base: NoteCols = {
    id: 'n0',
    connection_id: 'c1',
    family_id: null,
    db_name: 'shop',
    collection: 'orders',
    field_path: '',
    body: Buffer.from([1]),
    hidden: 0,
    reviewed: 1,
    author_kind: 'user',
    author_token_id: null,
  };
  const insert = (d: BetterSqlite3.Database, over: Partial<NoteCols>) => {
    const row = { ...base, ...over };
    return d
      .prepare(
        `INSERT INTO notes (id, connection_id, family_id, db_name, collection, field_path, body, hidden, reviewed,
                            author_kind, author_token_id, created_at, updated_at)
         VALUES (@id, @connection_id, @family_id, @db_name, @collection, @field_path, @body, @hidden, @reviewed,
                 @author_kind, @author_token_id, 'x', 'x')`,
      )
      .run(row);
  };

  function seeded(): BetterSqlite3.Database {
    const d = open();
    upTo(d, 25);
    addConnection(d, 'c1');
    addConnection(d, 'c2');
    addFamily(d, 'f1');
    return d;
  }

  it('migrates a populated version 24 database without touching its data and lands on 25', () => {
    const d = open();
    upTo(d, 24);
    addConnection(d, 'c1');
    addFamily(d, 'f1');
    d.prepare("UPDATE connections SET family_id = 'f1' WHERE id = 'c1'").run();
    d.prepare(
      `INSERT INTO reference_rules (id, connection_id, source_db, source_collection, source_field, target_db, target_collection, created_at, updated_at)
       VALUES ('r1', 'c1', 'shop', 'orders', 'customer_id', 'shop', 'customers', 'x', 'x')`,
    ).run();

    upTo(d, 25);

    expect((d.prepare('SELECT version FROM schema_version').get() as { version: number }).version).toBe(25);
    expect(d.prepare('SELECT id FROM reference_rules').all()).toEqual([{ id: 'r1' }]);
    expect(d.prepare("SELECT family_id FROM connections WHERE id = 'c1'").get()).toEqual({ family_id: 'f1' });
    expect(d.prepare('SELECT COUNT(*) AS n FROM notes').get()).toEqual({ n: 0 });
  });

  it('declares the columns with their types, defaults and the sealed body as a nullable blob', () => {
    const d = seeded();
    const cols = d.prepare("PRAGMA table_info('notes')").all() as Array<{ name: string; type: string; notnull: number; dflt_value: string | null }>;
    const by = (name: string) => cols.find((c) => c.name === name);
    expect(by('body')).toMatchObject({ type: 'BLOB', notnull: 0 });
    expect(by('collection')).toMatchObject({ type: 'TEXT', notnull: 1, dflt_value: "''" });
    expect(by('field_path')).toMatchObject({ type: 'TEXT', notnull: 1, dflt_value: "''" });
    expect(by('hidden')).toMatchObject({ type: 'INTEGER', notnull: 1, dflt_value: '0' });
    expect(by('reviewed')).toMatchObject({ type: 'INTEGER', notnull: 1, dflt_value: '1' });
    expect(by('author_token_id')).toMatchObject({ notnull: 0 });
    expect(by('author_name')).toMatchObject({ notnull: 0 });
    // A Note outlives the Agent that wrote it: the token is no foreign key.
    const fks = d.prepare("PRAGMA foreign_key_list('notes')").all() as Array<{ table: string; from: string }>;
    expect(fks.map((f) => `${f.from}>${f.table}`).sort((a, b) => a.localeCompare(b))).toEqual([
      'connection_id>connections',
      'family_id>connection_families',
    ]);
  });

  describe('CHECK constraints', () => {
    it('refuses a row with no owner or two owners', () => {
      const d = seeded();
      expect(() => insert(d, { id: 'a', connection_id: null, family_id: null })).toThrow(/CHECK/);
      expect(() => insert(d, { id: 'b', connection_id: 'c1', family_id: 'f1' })).toThrow(/CHECK/);
      insert(d, { id: 'c', connection_id: null, family_id: 'f1' });
    });

    it('refuses an empty database name', () => {
      expect(() => insert(seeded(), { id: 'a', db_name: '' })).toThrow(/CHECK/);
    });

    it('refuses a field path with no collection', () => {
      const d = seeded();
      expect(() => insert(d, { id: 'a', collection: '', field_path: 'sku' })).toThrow(/CHECK/);
      insert(d, { id: 'b', collection: 'orders', field_path: 'sku' });
      insert(d, { id: 'c', collection: '', field_path: '' });
    });

    it('lets only a Connection-owned row be hidden, and ties hidden to an empty body', () => {
      const d = seeded();
      expect(() => insert(d, { id: 'a', connection_id: null, family_id: 'f1', hidden: 1, body: null })).toThrow(/CHECK/);
      expect(() => insert(d, { id: 'b', hidden: 1 })).toThrow(/CHECK/);
      expect(() => insert(d, { id: 'c', hidden: 0, body: null })).toThrow(/CHECK/);
      insert(d, { id: 'd', hidden: 1, body: null });
    });

    it('ties the Agent token to an Agent author and forbids an Unreviewed user Note', () => {
      const d = seeded();
      expect(() => insert(d, { id: 'a', author_kind: 'user', author_token_id: 't1' })).toThrow(/CHECK/);
      expect(() => insert(d, { id: 'b', author_kind: 'agent', author_token_id: null })).toThrow(/CHECK/);
      expect(() => insert(d, { id: 'c', author_kind: 'robot' })).toThrow(/CHECK/);
      expect(() => insert(d, { id: 'd', reviewed: 0 })).toThrow(/CHECK/);
      expect(() => insert(d, { id: 'e', hidden: 2, body: null })).toThrow(/CHECK/);
      expect(() => insert(d, { id: 'f', reviewed: 2 })).toThrow(/CHECK/);
      insert(d, { id: 'g', author_kind: 'agent', author_token_id: 't1', reviewed: 0 });
      insert(d, { id: 'h', collection: 'users', author_kind: 'agent', author_token_id: 't1', reviewed: 1 });
    });
  });

  describe('uniqueness', () => {
    it('keeps one Note per owner and target, but lets a Connection and its Family share one', () => {
      const d = seeded();
      insert(d, { id: 'a' });
      insert(d, { id: 'b', connection_id: null, family_id: 'f1' });
      expect(() => insert(d, { id: 'c' })).toThrow(/UNIQUE/);
      expect(() => insert(d, { id: 'd', connection_id: null, family_id: 'f1' })).toThrow(/UNIQUE/);
      // Another Connection, another field, another Collection or another Database is another target.
      insert(d, { id: 'e', connection_id: 'c2' });
      insert(d, { id: 'f', field_path: 'sku' });
      insert(d, { id: 'g', collection: 'users' });
      insert(d, { id: 'h', db_name: 'crm' });
    });

    it('treats the empty collection and field as part of the key, so the Database Note and the Collection Note coexist', () => {
      const d = seeded();
      insert(d, { id: 'a', collection: '', field_path: '' });
      insert(d, { id: 'b', collection: 'orders', field_path: '' });
      expect(() => insert(d, { id: 'c', collection: '', field_path: '' })).toThrow(/UNIQUE/);
    });
  });

  describe('cascades', () => {
    it("deletes only a Connection's own Notes with the Connection", () => {
      const d = seeded();
      insert(d, { id: 'own1' });
      insert(d, { id: 'own2', collection: 'users' });
      insert(d, { id: 'other', connection_id: 'c2' });
      insert(d, { id: 'shared', connection_id: null, family_id: 'f1' });
      d.prepare("DELETE FROM connections WHERE id = 'c1'").run();
      expect(d.prepare('SELECT id FROM notes ORDER BY id').all()).toEqual([{ id: 'other' }, { id: 'shared' }]);
    });

    it("deletes a Family's Notes with the Family and leaves its members' own", () => {
      const d = seeded();
      d.prepare("UPDATE connections SET family_id = 'f1' WHERE id = 'c1'").run();
      insert(d, { id: 'own' });
      insert(d, { id: 'shared', connection_id: null, family_id: 'f1' });
      d.prepare("DELETE FROM connection_families WHERE id = 'f1'").run();
      expect(d.prepare('SELECT id FROM notes').all()).toEqual([{ id: 'own' }]);
    });

    it('refuses a Note for an owner that does not exist', () => {
      const d = seeded();
      expect(() => insert(d, { id: 'a', connection_id: 'nope' })).toThrow(/FOREIGN KEY/);
      expect(() => insert(d, { id: 'b', connection_id: null, family_id: 'nope' })).toThrow(/FOREIGN KEY/);
    });
  });

  it('indexes the Unreviewed Notes of an Agent', () => {
    const d = seeded();
    const names = (d.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'notes'").all() as Array<{ name: string }>).map((r) => r.name);
    expect(names).toEqual(expect.arrayContaining(['uq_notes_connection_target', 'uq_notes_family_target', 'idx_notes_unreviewed_author']));
  });
});
