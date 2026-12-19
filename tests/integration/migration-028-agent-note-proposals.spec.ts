import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, afterEach } from 'vitest';
import BetterSqlite3 from 'better-sqlite3';
import { runMigrations } from '../../electron/db/migrationRunner';
import { loadMigrationsFromDisk, latestMigrationVersion } from '../helpers/db';

const VERSION = 28;

describe('migration 028: Note Proposals and trusted Agents', () => {
  let db: BetterSqlite3.Database | null = null;
  let dir: string | null = null;

  afterEach(() => {
    db?.close();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    db = null;
    dir = null;
  });

  function open(): BetterSqlite3.Database {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'latelier-mig28-'));
    db = new BetterSqlite3(path.join(dir, 'test.db'));
    db.pragma('foreign_keys = ON');
    return db;
  }

  function migrated(): BetterSqlite3.Database {
    const d = open();
    runMigrations(d, loadMigrationsFromDisk());
    return d;
  }

  const proposal = (d: BetterSqlite3.Database, over: Record<string, unknown> = {}) =>
    d
      .prepare(
        `INSERT INTO agent_note_proposals (id, status, connection_id, connection_name, db_name, collection, token_id, created_at, updated_at, decided_at, expires_at)
         VALUES (@id, @status, 'c1', 'prod', @db_name, @collection, @token_id, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z', @decided_at, '2026-12-31T00:00:00.000Z')`,
      )
      .run({ id: 'p1', status: 'pending', db_name: 'shop', collection: 'orders', token_id: 't1', decided_at: null, ...over });

  const line = (d: BetterSqlite3.Database, over: Record<string, unknown> = {}) =>
    d
      .prepare("INSERT INTO agent_note_proposal_lines (id, proposal_id, field_path, body, status, note_id) VALUES (@id, @proposal_id, @field_path, x'01', @status, @note_id)")
      .run({ id: 'l1', proposal_id: 'p1', field_path: 'status', status: 'pending', note_id: null, ...over });

  it('is the next version and sets schema_version', () => {
    const d = migrated();
    expect(loadMigrationsFromDisk().some((m) => m.version === VERSION && m.name === '028-agent-note-proposals.sql')).toBe(true);
    expect(latestMigrationVersion()).toBeGreaterThanOrEqual(VERSION);
    expect((d.prepare('SELECT version FROM schema_version').get() as { version: number }).version).toBe(latestMigrationVersion());
  });

  it('turns trust off for every token that already exists, and refuses any value but 0 or 1', () => {
    const d = open();
    runMigrations(d, loadMigrationsFromDisk().filter((m) => m.version < VERSION));
    d.prepare("INSERT INTO agent_tokens (id, name, token_hash, created_at) VALUES ('t-old', 'Claude', 'h', '2026-11-01T00:00:00.000Z')").run();
    runMigrations(d, loadMigrationsFromDisk());
    expect(d.prepare("SELECT save_notes_unreviewed AS v FROM agent_tokens WHERE id = 't-old'").get()).toEqual({ v: 0 });
    expect(() => d.prepare("UPDATE agent_tokens SET save_notes_unreviewed = 2 WHERE id = 't-old'").run()).toThrow(/CHECK constraint failed/);
    d.prepare("UPDATE agent_tokens SET save_notes_unreviewed = 1 WHERE id = 't-old'").run();
    expect(d.prepare("SELECT save_notes_unreviewed AS v FROM agent_tokens WHERE id = 't-old'").get()).toEqual({ v: 1 });
  });

  it('adds a nullable sealed call summary to the Read Log, null on rows written before it', () => {
    const d = migrated();
    const col = (d.prepare('PRAGMA table_info(agent_read_log)').all() as Array<{ name: string; type: string; notnull: number }>).find(
      (c) => c.name === 'result_summary',
    );
    expect(col).toMatchObject({ type: 'BLOB', notnull: 0 });
  });

  it('refuses a status outside the four, and an open Proposal with a decided_at or a closed one without', () => {
    const d = migrated();
    // With and without decided_at, so the decided_at rule cannot be what refuses it.
    expect(() => proposal(d, { status: 'accepted' })).toThrow(/CHECK constraint failed/);
    expect(() => proposal(d, { status: 'accepted', decided_at: '2026-12-02T00:00:00.000Z' })).toThrow(/CHECK constraint failed/);
    expect(() => proposal(d, { status: 'pending', decided_at: '2026-12-02T00:00:00.000Z' })).toThrow(/CHECK constraint failed/);
    expect(() => proposal(d, { status: 'later', decided_at: '2026-12-02T00:00:00.000Z' })).toThrow(/CHECK constraint failed/);
    expect(() => proposal(d, { status: 'decided', decided_at: null })).toThrow(/CHECK constraint failed/);
    expect(() => proposal(d, { status: 'expired', decided_at: null })).toThrow(/CHECK constraint failed/);
    expect(() => proposal(d, { db_name: '' })).toThrow(/CHECK constraint failed/);
    proposal(d, { id: 'ok-decided', status: 'decided', decided_at: '2026-12-02T00:00:00.000Z' });
    proposal(d, { id: 'ok-expired', status: 'expired', decided_at: '2026-12-02T00:00:00.000Z' });
    expect((d.prepare('SELECT COUNT(*) AS n FROM agent_note_proposals').get() as { n: number }).n).toBe(2);
  });

  it('holds one open Proposal per token and target, pending or later, while closed ones may repeat', () => {
    const d = migrated();
    proposal(d);
    expect(() => proposal(d, { id: 'p2' })).toThrow(/UNIQUE constraint failed/);
    expect(() => proposal(d, { id: 'p2', status: 'later' })).toThrow(/UNIQUE constraint failed/);
    proposal(d, { id: 'p3', token_id: 't2' });
    proposal(d, { id: 'p4', collection: 'customers' });
    proposal(d, { id: 'p5', collection: '' });
    proposal(d, { id: 'p6', status: 'decided', decided_at: '2026-12-02T00:00:00.000Z' });
    proposal(d, { id: 'p7', status: 'expired', decided_at: '2026-12-02T00:00:00.000Z' });
    expect((d.prepare('SELECT COUNT(*) AS n FROM agent_note_proposals').get() as { n: number }).n).toBe(6);
  });

  it('holds one line per field, and an accepted line, and only one, names its Note', () => {
    const d = migrated();
    proposal(d);
    line(d);
    expect(() => line(d, { id: 'l2' })).toThrow(/UNIQUE constraint failed/);
    expect(() => line(d, { field_path: 'other' })).toThrow(/UNIQUE constraint failed/);
    expect(() => line(d, { id: 'l3', field_path: 'a', status: 'accepted', note_id: null })).toThrow(/CHECK constraint failed/);
    expect(() => line(d, { id: 'l3', field_path: 'a', status: 'declined', note_id: 'n1' })).toThrow(/CHECK constraint failed/);
    expect(() => line(d, { id: 'l3', field_path: 'a', status: 'rejected' })).toThrow(/CHECK constraint failed/);
    line(d, { id: 'l4', field_path: 'b', status: 'accepted', note_id: 'n1' });
    line(d, { id: 'l5', field_path: '', status: 'obsolete' });
    expect((d.prepare('SELECT COUNT(*) AS n FROM agent_note_proposal_lines').get() as { n: number }).n).toBe(3);
  });
});
