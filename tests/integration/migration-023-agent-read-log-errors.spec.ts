import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, afterEach } from 'vitest';
import BetterSqlite3 from 'better-sqlite3';
import { runMigrations } from '../../electron/db/migrationRunner';
import { AgentReadLogRepo } from '../../electron/db/repositories/AgentReadLogRepo';
import { createTempCipher, loadMigrationsFromDisk, latestMigrationVersion } from '../helpers/db';

describe('migration 023: error detail on the Agent Read Log', () => {
  let db: BetterSqlite3.Database | null = null;
  let dir: string | null = null;

  afterEach(() => {
    db?.close();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    db = null;
    dir = null;
  });

  function open(): BetterSqlite3.Database {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mongolab-mig23-'));
    db = new BetterSqlite3(path.join(dir, 'test.db'));
    db.pragma('foreign_keys = ON');
    return db;
  }

  const insertOld = (d: BetterSqlite3.Database, id: string, outcome: string) =>
    d
      .prepare(
        `INSERT INTO agent_read_log (id, ts, tool, request_json, duration_ms, outcome, session_id)
         VALUES (?, '2026-11-27T10:00:00.000Z', 'find', x'0102', 5, ?, 's1')`,
      )
      .run(id, outcome);

  it('adds three nullable columns, with the sealed text a BLOB, and leaves the version at the latest', () => {
    const d = open();
    runMigrations(d, loadMigrationsFromDisk());
    const cols = d.prepare("PRAGMA table_info('agent_read_log')").all() as Array<{ name: string; type: string; notnull: number }>;
    const by = (name: string) => cols.find((c) => c.name === name);
    expect(by('server_code')).toMatchObject({ type: 'INTEGER', notnull: 0 });
    expect(by('code_name')).toMatchObject({ type: 'TEXT', notnull: 0 });
    expect(by('error_message')).toMatchObject({ type: 'BLOB', notnull: 0 });
    expect((d.prepare('SELECT version FROM schema_version').get() as { version: number }).version).toBe(latestMigrationVersion());
  });

  it('keeps rows written before it unchanged, with null error fields, and reads them as no detail recorded', () => {
    const d = open();
    const all = loadMigrationsFromDisk();
    runMigrations(
      d,
      all.filter((m) => m.version < 23),
    );
    expect((d.prepare('SELECT version FROM schema_version').get() as { version: number }).version).toBe(22);
    insertOld(d, 'old-ok', 'ok');
    insertOld(d, 'old-timeout', 'TIMEOUT');
    const before = d.prepare('SELECT * FROM agent_read_log ORDER BY id').all() as Array<Record<string, unknown>>;
    expect(before).toHaveLength(2);

    runMigrations(d, all);

    const after = d.prepare('SELECT * FROM agent_read_log ORDER BY id').all() as Array<Record<string, unknown>>;
    // Every column the row had keeps its value; every column added since, this one's three and any later migration's, reads null.
    const oldColumns = Object.keys(before[0]!);
    expect(after.map((row) => Object.fromEntries(oldColumns.map((k) => [k, row[k]])))).toEqual(before);
    for (const row of after) {
      const added = Object.keys(row).filter((k) => !oldColumns.includes(k));
      expect(added).toEqual(expect.arrayContaining(['server_code', 'code_name', 'error_message']));
      for (const k of added) expect(row[k], k).toBeNull();
    }
    // The repository reads an old failed row as one with no recorded detail, not as an error.
    const repo = new AgentReadLogRepo(d, createTempCipher());
    expect(repo.listCalls({ outcome: 'failed', limit: 10 })).toEqual([
      expect.objectContaining({ id: 'old-timeout', serverCode: null, codeName: null, errorMessage: null, outcome: 'TIMEOUT' }),
    ]);
  });

  it('stores a new error row beside an old one, and an old row stays null', () => {
    const d = open();
    const all = loadMigrationsFromDisk();
    runMigrations(
      d,
      all.filter((m) => m.version < 23),
    );
    insertOld(d, 'old', 'DB_ERROR');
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
      docCount: 0,
      bytes: 0,
      durationMs: 1,
      outcome: 'DB_ERROR',
      truncated: false,
      serverCode: 2,
      codeName: 'BadValue',
      errorMessage: 'DB_ERROR: x',
    });
    const rows = repo.listCalls({ outcome: 'failed', limit: 10 });
    expect(rows.map((r) => [r.id, r.serverCode, r.codeName, r.errorMessage])).toEqual([
      [id, 2, 'BadValue', 'DB_ERROR: x'],
      ['old', null, null, null],
    ]);
  });
});
