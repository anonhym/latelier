import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, afterEach } from 'vitest';
import BetterSqlite3 from 'better-sqlite3';
import { runMigrations } from '../../electron/db/migrationRunner';
import { insertConnectionRow, loadMigrationsFromDisk, latestMigrationVersion } from '../helpers/db';

// 007 folds an aggregation tab into its collection tab through a subquery. On
// SQLite 3.54.1 and later the subquery's json() loses its JSON subtype, so the
// sub-view lands as a quoted string. These rows are built that way directly,
// with the sub-view bound as plain text, so the spec does not depend on which
// SQLite the test run links.
describe('migration 029: a folded Aggregation sub-view is an object', () => {
  let db: BetterSqlite3.Database | null = null;
  let dir: string | null = null;

  afterEach(() => {
    db?.close();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    db = null;
    dir = null;
  });

  function atVersion28(): BetterSqlite3.Database {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mongolab-mig29-'));
    db = new BetterSqlite3(path.join(dir, 'test.db'));
    db.pragma('foreign_keys = ON');
    runMigrations(
      db,
      loadMigrationsFromDisk().filter((m) => m.version < 29),
    );
    expect((db.prepare('SELECT version FROM schema_version').get() as { version: number }).version).toBe(28);
    insertConnectionRow(db, 'conn');
    return db;
  }

  const insertTab = (d: BetterSqlite3.Database, id: string, stateJson: string) =>
    d
      .prepare(
        `INSERT INTO workspace_tabs (id, connection_id, kind, db_name, collection, state_json, position, opened_at)
         VALUES (?, 'conn', 'collection', 'd', ?, ?, 0, '2026-12-01T00:00:00.000Z')`,
      )
      .run(id, id, stateJson);

  const stateOf = (d: BetterSqlite3.Database, id: string) =>
    (d.prepare('SELECT state_json FROM workspace_tabs WHERE id = ?').get(id) as { state_json: string }).state_json;

  const runAll = (d: BetterSqlite3.Database) => runMigrations(d, loadMigrationsFromDisk());

  it('turns a sub-view stored as a string back into its object and drops its lastRun', () => {
    const d = atVersion28();
    const sub = JSON.stringify({
      stages: [{ id: 1, op: '$match', body: '{}', enabled: true }],
      activeStageId: null,
      lastRun: { docs: [{ secret: 1 }] },
    });
    insertTab(d, 'broken', JSON.stringify({ view: 'JSON', activeView: 'aggregation', aggregation: sub }));
    expect(typeof JSON.parse(stateOf(d, 'broken')).aggregation).toBe('string');

    runAll(d);

    const state = JSON.parse(stateOf(d, 'broken'));
    expect(state.view).toBe('JSON');
    expect(state.activeView).toBe('aggregation');
    expect(state.aggregation.stages).toHaveLength(1);
    expect(state.aggregation.stages[0].op).toBe('$match');
    expect(state.aggregation).not.toHaveProperty('lastRun');
    expect((d.prepare('SELECT version FROM schema_version').get() as { version: number }).version).toBe(latestMigrationVersion());
  });

  it('leaves an object sub-view, a non-JSON string, a JSON array string and invalid state_json as they were', () => {
    const d = atVersion28();
    const good = JSON.stringify({ view: 'Tree', aggregation: { stages: [], outputView: 'Tree' } });
    const plainText = JSON.stringify({ view: 'Tree', aggregation: 'not json' });
    const arrayText = JSON.stringify({ view: 'Tree', aggregation: '[1,2]' });
    const invalid = '{not valid json';
    insertTab(d, 'good', good);
    insertTab(d, 'plain', plainText);
    insertTab(d, 'array', arrayText);
    insertTab(d, 'invalid', invalid);

    runAll(d);

    expect(JSON.parse(stateOf(d, 'good'))).toEqual(JSON.parse(good));
    expect(JSON.parse(stateOf(d, 'plain'))).toEqual(JSON.parse(plainText));
    expect(JSON.parse(stateOf(d, 'array'))).toEqual(JSON.parse(arrayText));
    expect(stateOf(d, 'invalid')).toBe(invalid);
  });
});
