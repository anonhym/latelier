import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, afterEach } from 'vitest';
import BetterSqlite3 from 'better-sqlite3';
import { runMigrations } from '../../electron/db/migrationRunner';
import { AgentReadLogRepo } from '../../electron/db/repositories/AgentReadLogRepo';
import { createTempCipher, loadMigrationsFromDisk, latestMigrationVersion } from '../helpers/db';

describe('migration 027: why an Agent Read Log row was cut', () => {
  let db: BetterSqlite3.Database | null = null;
  let dir: string | null = null;

  afterEach(() => {
    db?.close();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    db = null;
    dir = null;
  });

  function open(): BetterSqlite3.Database {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mongolab-mig27-'));
    db = new BetterSqlite3(path.join(dir, 'test.db'));
    db.pragma('foreign_keys = ON');
    return db;
  }

  /** A database at version 26: the Catalog's 025 and Notes' 026 are applied, 027 is not. */
  function atVersion26(d: BetterSqlite3.Database) {
    const all = loadMigrationsFromDisk();
    runMigrations(
      d,
      all.filter((m) => m.version < 27),
    );
    expect((d.prepare('SELECT version FROM schema_version').get() as { version: number }).version).toBe(26);
    return all;
  }

  const insertOld = (d: BetterSqlite3.Database, id: string, truncated: number) =>
    d
      .prepare(
        `INSERT INTO agent_read_log (id, ts, tool, request_json, duration_ms, outcome, session_id, truncated)
         VALUES (?, '2026-11-27T10:00:00.000Z', 'find', x'0102', 5, 'ok', 's1', ?)`,
      )
      .run(id, truncated);

  it('adds one nullable TEXT column and leaves the version at the latest', () => {
    const d = open();
    runMigrations(d, loadMigrationsFromDisk());
    const cols = d.prepare("PRAGMA table_info('agent_read_log')").all() as Array<{ name: string; type: string; notnull: number }>;
    expect(cols.find((c) => c.name === 'applied_limits')).toMatchObject({ type: 'TEXT', notnull: 0 });
    expect((d.prepare('SELECT version FROM schema_version').get() as { version: number }).version).toBe(latestMigrationVersion());
  });

  it('runs over a populated database, keeps its rows unchanged, and reads a legacy cut row as cut with no reason', () => {
    const d = open();
    const all = atVersion26(d);
    insertOld(d, 'old-whole', 0);
    insertOld(d, 'old-cut', 1);
    const before = d.prepare('SELECT * FROM agent_read_log ORDER BY id').all() as Array<Record<string, unknown>>;

    runMigrations(d, all);

    const after = d.prepare('SELECT * FROM agent_read_log ORDER BY id').all() as Array<Record<string, unknown>>;
    // Every column the row had keeps its value; every column added since, this one's and any later migration's, reads null.
    const oldColumns = Object.keys(before[0]!);
    expect(after.map((row) => Object.fromEntries(oldColumns.map((k) => [k, row[k]])))).toEqual(before);
    for (const row of after) {
      const added = Object.keys(row).filter((k) => !oldColumns.includes(k));
      expect(added).toContain('applied_limits');
      for (const k of added) expect(row[k], k).toBeNull();
    }
    const repo = new AgentReadLogRepo(d, createTempCipher());
    expect(repo.listCalls({ outcome: 'all', limit: 10 }).map((r) => [r.id, r.truncated, r.appliedLimits])).toEqual([
      ['old-whole', false, null],
      ['old-cut', true, null],
    ]);
  });

  it('stores a new cut row beside an old one', () => {
    const d = open();
    const all = atVersion26(d);
    insertOld(d, 'old-cut', 1);
    runMigrations(d, all);
    const repo = new AgentReadLogRepo(d, createTempCipher());
    const id = repo.insert({
      ts: '2026-12-10T10:00:00.000Z',
      tokenId: null,
      tokenName: null,
      clientName: null,
      clientVersion: null,
      connectionId: null,
      connectionName: null,
      database: null,
      collection: null,
      tool: 'find',
      requestJson: '{}',
      docCount: 50,
      bytes: 9000,
      durationMs: 1,
      outcome: 'ok',
      truncated: true,
      appliedLimits: ['limit', 'bytes'],
    });
    expect(repo.listCalls({ outcome: 'all', limit: 10 }).map((r) => [r.id, r.appliedLimits])).toEqual([
      [id, ['limit', 'bytes']],
      ['old-cut', null],
    ]);
  });

  it.each(['limit', 'bytes', 'limit,bytes'])('accepts %s', (value) => {
    const d = open();
    runMigrations(d, loadMigrationsFromDisk());
    insertOld(d, 'x', 1);
    expect(() => d.prepare('UPDATE agent_read_log SET applied_limits = ? WHERE id = ?').run(value, 'x')).not.toThrow();
  });

  it.each(['bytes,limit', 'size', '', 'limit,limit'])('refuses %j', (value) => {
    const d = open();
    runMigrations(d, loadMigrationsFromDisk());
    insertOld(d, 'x', 1);
    expect(() => d.prepare('UPDATE agent_read_log SET applied_limits = ? WHERE id = ?').run(value, 'x')).toThrow(/CHECK/);
  });
});
