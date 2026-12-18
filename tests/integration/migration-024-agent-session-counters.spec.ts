import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, afterEach } from 'vitest';
import BetterSqlite3 from 'better-sqlite3';
import { runMigrations } from '../../electron/db/migrationRunner';
import { AgentSessionRepo } from '../../electron/db/repositories/AgentSessionRepo';
import { outcomeKind, REFUSED_CODES } from '../../electron/agent/outcomeClass';
import { createTempCipher, loadMigrationsFromDisk, latestMigrationVersion } from '../helpers/db';

const MIGRATION_FILE = path.join(__dirname, '../../electron/db/migrations/024-agent-session-counters.sql');
/** Refused codes added after migration 024 was merged: its backfill SQL cannot name them. */
const CODES_ADDED_AFTER_024: readonly string[] = ['NOTE_HAS_VALUE', 'QUERY_DECLINED', 'QUERY_LIMIT'];

describe('migration 024: stored counters on Agent sessions', () => {
  let db: BetterSqlite3.Database | null = null;
  let dir: string | null = null;

  afterEach(() => {
    db?.close();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    db = null;
    dir = null;
  });

  function open(): BetterSqlite3.Database {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mongolab-mig24-'));
    db = new BetterSqlite3(path.join(dir, 'test.db'));
    db.pragma('foreign_keys = ON');
    return db;
  }

  const before024 = (d: BetterSqlite3.Database) =>
    runMigrations(
      d,
      loadMigrationsFromDisk().filter((m) => m.version < 24),
    );

  const insertSession = (d: BetterSqlite3.Database, id: string, startedAt: string, token = 't1') =>
    d.prepare('INSERT INTO agent_sessions (id, token_id, started_at) VALUES (?, ?, ?)').run(id, token, startedAt);

  let seq = 0;
  const insertRow = (d: BetterSqlite3.Database, sessionId: string | null, outcome: string, ts: string) =>
    d
      .prepare(`INSERT INTO agent_read_log (id, ts, tool, duration_ms, outcome, session_id) VALUES (?, ?, 'find', 5, ?, ?)`)
      .run(`r${(seq += 1)}`, ts, outcome, sessionId);

  /** What the counters of a session must be, worked out from its rows by the one classification in TypeScript. */
  function expected(rows: Array<{ outcome: string; ts: string }>) {
    const calls = rows.filter((r) => outcomeKind(r.outcome) !== 'asked');
    return {
      call_count: calls.length,
      refused_count: calls.filter((r) => outcomeKind(r.outcome) === 'refused').length,
      failed_count: calls.filter((r) => outcomeKind(r.outcome) === 'failed').length,
      last_call_at: calls.length === 0 ? null : calls.map((r) => r.ts).sort((a, b) => a.localeCompare(b))[calls.length - 1],
    };
  }

  it('adds the four columns with the defaults, the indexes, and leaves the version at the latest', () => {
    const d = open();
    runMigrations(d, loadMigrationsFromDisk());
    const cols = d.prepare("PRAGMA table_info('agent_sessions')").all() as Array<{ name: string; type: string; notnull: number; dflt_value: string | null }>;
    const by = (name: string) => cols.find((c) => c.name === name);
    for (const name of ['call_count', 'refused_count', 'failed_count']) {
      expect(by(name)).toMatchObject({ type: 'INTEGER', notnull: 1, dflt_value: '0' });
    }
    expect(by('last_call_at')).toMatchObject({ type: 'TEXT', notnull: 0 });
    const indexes = (d.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all() as Array<{ name: string }>).map((r) => r.name);
    expect(indexes).toEqual(
      expect.arrayContaining([
        'idx_agent_sessions_token',
        'idx_agent_sessions_started',
        'idx_agent_sessions_tok_active',
        'idx_agent_sessions_tok_calls',
        'idx_agent_sessions_active',
        'idx_agent_sessions_calls',
      ]),
    );
    expect((d.prepare('SELECT version FROM schema_version').get() as { version: number }).version).toBe(latestMigrationVersion());
  });

  it('backfills every session from the rows already in the log, one classification for every outcome', () => {
    const d = open();
    before024(d);
    expect((d.prepare('SELECT version FROM schema_version').get() as { version: number }).version).toBe(23);

    // Every outcome the app writes, an asking round, and one a later version could add (a failure, not a refusal).
    const outcomes = [
      'ok',
      'INPUT_REQUIRED',
      'ACCESS_OFF',
      'ALREADY_CONFIGURED',
      'INVALID_INPUT',
      'JS_NOT_ALLOWED',
      'NAMESPACE_DENIED',
      'NOT_OPEN',
      'NOT_SHARED',
      'PROPOSAL_DECLINED',
      'PROPOSAL_LIMIT',
      'STAGE_NOT_ALLOWED',
      'TIMEOUT',
      'DB_ERROR',
      'UNREACHABLE',
      'INTERNAL',
      'BUSY',
      'CANCELLED',
      'FUTURE_OUTCOME',
    ];
    insertSession(d, 'all', '2026-11-27T10:00:00.000Z');
    const allRows = outcomes.map((outcome, i) => ({ outcome, ts: `2026-11-27T10:${String(i + 1).padStart(2, '0')}:00.000Z` }));
    // Inserted newest first, so the last call is not the last row written.
    for (const r of [...allRows].reverse()) insertRow(d, 'all', r.outcome, r.ts);

    insertSession(d, 'mixed', '2026-11-28T10:00:00.000Z');
    const mixedRows = [
      { outcome: 'ok', ts: '2026-11-28T10:00:01.000Z' },
      { outcome: 'ok', ts: '2026-11-28T10:00:02.000Z' },
      { outcome: 'NOT_OPEN', ts: '2026-11-28T10:00:03.000Z' },
      { outcome: 'INPUT_REQUIRED', ts: '2026-11-28T10:00:09.000Z' },
    ];
    for (const r of mixedRows) insertRow(d, 'mixed', r.outcome, r.ts);

    insertSession(d, 'asked-only', '2026-11-29T10:00:00.000Z');
    insertRow(d, 'asked-only', 'INPUT_REQUIRED', '2026-11-29T10:00:01.000Z');

    insertSession(d, 'silent', '2026-11-30T10:00:00.000Z');
    // Rows that belong to no session, or to one with no row, move nothing.
    insertRow(d, null, 'ok', '2026-11-30T10:00:01.000Z');
    insertRow(d, 'ghost', 'DB_ERROR', '2026-11-30T10:00:02.000Z');

    runMigrations(d, loadMigrationsFromDisk());

    const counters = (id: string) =>
      d.prepare('SELECT call_count, refused_count, failed_count, last_call_at FROM agent_sessions WHERE id = ?').get(id);
    expect(counters('all')).toEqual(expected(allRows));
    expect(counters('mixed')).toEqual(expected(mixedRows));
    expect(counters('mixed')).toEqual({ call_count: 3, refused_count: 1, failed_count: 0, last_call_at: '2026-11-28T10:00:03.000Z' });
    expect(counters('asked-only')).toEqual({ call_count: 0, refused_count: 0, failed_count: 0, last_call_at: null });
    expect(counters('silent')).toEqual({ call_count: 0, refused_count: 0, failed_count: 0, last_call_at: null });
    // The one outcome the app has no word for is a failure, never a refusal.
    expect((counters('all') as { failed_count: number }).failed_count).toBe(7);
    expect((counters('all') as { refused_count: number }).refused_count).toBe(10);
  });

  it('is the same classification as outcomeClass.ts: the refused list in the SQL is that file’s list', () => {
    const sql = fs.readFileSync(MIGRATION_FILE, 'utf8');
    // The codes inside the `IN (…)` that follows the marker.
    const listed = (marker: string) => {
      const start = sql.indexOf(marker);
      expect(start).toBeGreaterThan(-1);
      const list = /IN\s*\(([^)]*)\)/.exec(sql.slice(start));
      expect(list).not.toBeNull();
      return [...list![1]!.matchAll(/'([A-Za-z_]+)'/g)].map((m) => m[1]!);
    };
    // The migration's backfill is frozen at the refused codes that existed when it was written: a merged
    // migration is never edited, so a code added later is compared out rather than expected in its SQL.
    const refusedThen = REFUSED_CODES.filter((code) => !CODES_ADDED_AFTER_024.includes(code));
    const refused = listed('refused_count = (SELECT');
    expect([...refused].sort((a, b) => a.localeCompare(b))).toEqual(refusedThen);
    // The failed backfill excludes ok, the asking round and exactly the refused list.
    const failedExcludes = listed('failed_count = (SELECT');
    expect([...failedExcludes].sort((a, b) => a.localeCompare(b))).toEqual(['INPUT_REQUIRED', 'ok', ...refusedThen].sort((a, b) => a.localeCompare(b)));
    // Each code named here really is a refusal now, so the list cannot hide a typo or a code that moved.
    for (const code of CODES_ADDED_AFTER_024) expect(REFUSED_CODES).toContain(code);
  });

  it('keeps the counters of sessions that already have none at zero, and reads them through the repository', () => {
    const d = open();
    before024(d);
    insertSession(d, 's1', '2026-11-27T10:00:00.000Z');
    insertRow(d, 's1', 'TIMEOUT', '2026-11-27T10:00:05.000Z');
    runMigrations(d, loadMigrationsFromDisk());
    const repo = new AgentSessionRepo(d, createTempCipher());
    expect(repo.findById('s1')).toMatchObject({ callCount: 1, refusedCount: 0, failedCount: 1, lastCallAt: '2026-11-27T10:00:05.000Z' });
  });

  it.each([
    ['started', 'ORDER BY started_at DESC, id DESC', 'idx_agent_sessions_started'],
    ['lastCall', 'ORDER BY COALESCE(last_call_at, started_at) DESC, id DESC', 'idx_agent_sessions_active'],
    ['calls', 'ORDER BY call_count DESC, id DESC', 'idx_agent_sessions_calls'],
  ] as const)('orders by %s from an index, without a sort step', (_sort, orderBy, index) => {
    const d = open();
    runMigrations(d, loadMigrationsFromDisk());
    for (let i = 0; i < 50; i += 1) insertSession(d, `s${i}`, `2026-11-27T10:00:${String(i).padStart(2, '0')}.000Z`);
    const plan = (d.prepare(`EXPLAIN QUERY PLAN SELECT * FROM agent_sessions ${orderBy} LIMIT 10`).all() as Array<{ detail: string }>).map((r) => r.detail).join('\n');
    expect(plan).toContain(index);
    expect(plan).not.toContain('TEMP B-TREE');
  });

  it.each([
    ['started', 'ORDER BY started_at DESC, id DESC', 'idx_agent_sessions_token'],
    ['lastCall', 'ORDER BY COALESCE(last_call_at, started_at) DESC, id DESC', 'idx_agent_sessions_tok_active'],
    ['calls', 'ORDER BY call_count DESC, id DESC', 'idx_agent_sessions_tok_calls'],
  ] as const)('orders one Agent’s sessions by %s from a token index, without a sort step', (_sort, orderBy, index) => {
    const d = open();
    runMigrations(d, loadMigrationsFromDisk());
    for (let i = 0; i < 50; i += 1) insertSession(d, `s${i}`, `2026-11-27T10:00:${String(i).padStart(2, '0')}.000Z`, i % 2 ? 't1' : 't2');
    const plan = (
      d.prepare(`EXPLAIN QUERY PLAN SELECT * FROM agent_sessions WHERE token_id = 't1' ${orderBy} LIMIT 10`).all() as Array<{ detail: string }>
    )
      .map((r) => r.detail)
      .join('\n');
    expect(plan).toContain(index);
    expect(plan).not.toContain('TEMP B-TREE');
  });
});
