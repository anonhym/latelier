import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { RecentQueryRepo } from '../../electron/db/repositories/RecentQueryRepo';
import { RecentFieldValueRepo } from '../../electron/db/repositories/RecentFieldValueRepo';
import { AuditRepo } from '../../electron/db/repositories/AuditRepo';
import { AgentReadLogRepo } from '../../electron/db/repositories/AgentReadLogRepo';
import { AgentSessionRepo } from '../../electron/db/repositories/AgentSessionRepo';
import { AgentProposalRepo } from '../../electron/db/repositories/AgentProposalRepo';
import { AgentNoteProposalRepo } from '../../electron/db/repositories/AgentNoteProposalRepo';
import { MaintenanceService } from '../../electron/services/MaintenanceService';
import { createTempDb, type TempDb, createTempCipher } from '../helpers/db';

const CONNECTION_ID = 'conn-maint';

function insertRecent(db: TempDb['db'], id: string, ranAt: string): void {
  db.prepare(`
    INSERT INTO recent_queries (
      id, connection_id, db_name, collection, kind, payload_json,
      ran_at, duration_ms, result_count, error_code
    ) VALUES (
      ?, ?, 'mydb', 'items', 'find', '{}',
      ?, 5, 1, NULL
    )
  `).run(id, CONNECTION_ID, ranAt);
}

function seedConnection(db: TempDb['db']): void {
  db.prepare(`
    INSERT INTO connections (
      id, name, color, connection_type, host, port,
      auth_mech, tls_enabled, tls_verify, ssh_enabled,
      connect_timeout_ms, socket_timeout_ms, server_selection_timeout_ms,
      read_preference, max_pool_size, direct_connection,
      created_at, updated_at
    ) VALUES (
      ?, 'Test', '#1A6835', 'standard', 'localhost', 27017,
      'none', 1, 1, 0,
      10000, 30000, 30000,
      'primary', 100, 0,
      ?, ?
    )
  `).run(CONNECTION_ID, new Date().toISOString(), new Date().toISOString());
}

/**
 * Regression test for P1-2: previously MaintenanceService.purgeExpired reached into
 * `recentRepo.db` to run an ad-hoc DELETE. The repo is now responsible for the
 * SQL via `deleteOlderThan(days)`, and the public `db` field is removed.
 */
describe('RecentQueryRepo.deleteOlderThan + MaintenanceService.purgeExpired', () => {
  let tmp: TempDb;

  beforeEach(() => {
    tmp = createTempDb();
    seedConnection(tmp.db);
  });

  afterEach(() => {
    tmp.cleanup();
  });

  it('deleteOlderThan removes rows older than the threshold and keeps newer rows', () => {
    const repo = new RecentQueryRepo(tmp.db, createTempCipher());
    insertRecent(tmp.db, 'old', "datetime('now', '-90 days')");
    insertRecent(tmp.db, 'old2', "datetime('now', '-31 days')");
    insertRecent(tmp.db, 'fresh', "datetime('now', '-1 day')");

    // The helper inserted literal SQL strings into `ran_at`; rewrite them as
    // computed datetime values so the comparison is meaningful.
    tmp.db.prepare("UPDATE recent_queries SET ran_at = datetime('now', '-90 days') WHERE id = 'old'").run();
    tmp.db.prepare("UPDATE recent_queries SET ran_at = datetime('now', '-31 days') WHERE id = 'old2'").run();
    tmp.db.prepare("UPDATE recent_queries SET ran_at = datetime('now', '-1 day') WHERE id = 'fresh'").run();

    const deleted = repo.deleteOlderThan(30);
    expect(deleted).toBe(2);

    expect(repo.findById('fresh')).not.toBeNull();
    expect(repo.findById('old')).toBeNull();
    expect(repo.findById('old2')).toBeNull();
  });

  it('MaintenanceService.runIfNeeded calls deleteOlderThan on first run and skips inside the 24h window', () => {
    const repo = new RecentQueryRepo(tmp.db, createTempCipher());
    insertRecent(tmp.db, 'old', "datetime('now', '-60 days')");
    tmp.db.prepare("UPDATE recent_queries SET ran_at = datetime('now', '-60 days') WHERE id = 'old'").run();

    const calls: Array<{ key: string; value: unknown }> = [];
    const store = new Map<string, unknown>();
    const appState = {
      get: <T>(key: string) => (store.get(key) ?? null) as T | null,
      set: <T>(key: string, value: T) => {
        store.set(key, value);
        calls.push({ key, value });
      },
    };

    const svc = new MaintenanceService({ recentRepo: repo, recentFieldValueRepo: new RecentFieldValueRepo(tmp.db, createTempCipher()), auditRepo: new AuditRepo(tmp.db, createTempCipher()), agentReadLogRepo: new AgentReadLogRepo(tmp.db, createTempCipher()),
      agentSessionRepo: new AgentSessionRepo(tmp.db, createTempCipher()),
      agentProposalRepo: new AgentProposalRepo(tmp.db, createTempCipher()),
      agentNoteProposalRepo: new AgentNoteProposalRepo(tmp.db, createTempCipher()), checkpoint: () => {} });

    // First run — old row gone, lastRunAt set.
    svc.runIfNeeded(appState);
    expect(repo.findById('old')).toBeNull();
    expect(store.get('maintenance.lastRunAt')).toBeTruthy();

    // Reset call log; second invocation within 24h must not write again.
    calls.length = 0;
    insertRecent(tmp.db, 'still-old', "datetime('now', '-45 days')");
    tmp.db.prepare("UPDATE recent_queries SET ran_at = datetime('now', '-45 days') WHERE id = 'still-old'").run();

    svc.runIfNeeded(appState);
    expect(calls).toHaveLength(0);
    // still-old should remain because the purge did not re-run.
    expect(repo.findById('still-old')).not.toBeNull();
  });

  it('the sweep deletes Agent Read Log rows past 90 days and keeps newer ones', () => {
    const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();
    const insertRead = (id: string, ts: string) =>
      tmp.db.prepare("INSERT INTO agent_read_log (id, ts, tool, duration_ms, outcome) VALUES (?, ?, 'find', 1, 'ok')").run(id, ts);
    insertRead('read-91d', daysAgo(91));
    insertRead('read-89d', daysAgo(89));
    insertRead('read-now', daysAgo(0));
    const store = new Map<string, unknown>();
    new MaintenanceService({
      recentRepo: new RecentQueryRepo(tmp.db, createTempCipher()),
      recentFieldValueRepo: new RecentFieldValueRepo(tmp.db, createTempCipher()),
      auditRepo: new AuditRepo(tmp.db, createTempCipher()),
      agentReadLogRepo: new AgentReadLogRepo(tmp.db, createTempCipher()),
      agentSessionRepo: new AgentSessionRepo(tmp.db, createTempCipher()),
      agentProposalRepo: new AgentProposalRepo(tmp.db, createTempCipher()),
      agentNoteProposalRepo: new AgentNoteProposalRepo(tmp.db, createTempCipher()),
      checkpoint: () => {},
    }).runIfNeeded({
      get: <T>(key: string) => (store.get(key) ?? null) as T | null,
      set: <T>(key: string, value: T) => void store.set(key, value),
    });
    const ids = (tmp.db.prepare('SELECT id FROM agent_read_log ORDER BY id').all() as { id: string }[]).map((r) => r.id);
    expect(ids).toEqual(['read-89d', 'read-now']);
  });

  it('the sweep leaves a session’s stored counters alone when it prunes the log rows they counted', () => {
    const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();
    const sessions = new AgentSessionRepo(tmp.db, createTempCipher());
    const log = new AgentReadLogRepo(tmp.db, createTempCipher());
    sessions.insert({ id: 's1', tokenId: 't1', tokenName: 'A', clientName: null, clientVersion: null, folder: null, startedAt: daysAgo(120) });
    const entry = (ts: string, outcome: 'ok' | 'TIMEOUT' | 'NOT_OPEN') => ({
      sessionId: 's1',
      ts,
      tokenId: 't1',
      tokenName: 'A',
      clientName: null,
      clientVersion: null,
      connectionId: null,
      connectionName: null,
      database: null,
      collection: null,
      tool: 'find',
      requestJson: null,
      docCount: 0,
      bytes: 0,
      durationMs: 1,
      outcome,
      truncated: false,
    });
    log.insert(entry(daysAgo(100), 'TIMEOUT'));
    log.insert(entry(daysAgo(95), 'NOT_OPEN'));
    const recent = daysAgo(1);
    log.insert(entry(recent, 'ok'));
    const store = new Map<string, unknown>();
    new MaintenanceService({
      recentRepo: new RecentQueryRepo(tmp.db, createTempCipher()),
      recentFieldValueRepo: new RecentFieldValueRepo(tmp.db, createTempCipher()),
      auditRepo: new AuditRepo(tmp.db, createTempCipher()),
      agentReadLogRepo: log,
      agentSessionRepo: sessions,
      agentProposalRepo: new AgentProposalRepo(tmp.db, createTempCipher()),
      agentNoteProposalRepo: new AgentNoteProposalRepo(tmp.db, createTempCipher()),
      checkpoint: () => {},
    }).runIfNeeded({
      get: <T>(key: string) => (store.get(key) ?? null) as T | null,
      set: <T>(key: string, value: T) => void store.set(key, value),
    });
    expect(log.count()).toBe(1);
    expect(sessions.findById('s1')).toMatchObject({ callCount: 3, refusedCount: 1, failedCount: 1, lastCallAt: recent });
  });

  it('the same sweep deletes Agent sessions that ended over 90 days ago and never a live one', () => {
    const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();
    const insertSession = (id: string, endedAt: string | null) =>
      tmp.db
        .prepare("INSERT INTO agent_sessions (id, started_at, ended_at, end_reason) VALUES (?, ?, ?, ?)")
        .run(id, daysAgo(300), endedAt, endedAt === null ? null : 'client-closed');
    insertSession('ended-91d', daysAgo(91));
    insertSession('ended-89d', daysAgo(89));
    insertSession('live-300d', null);
    const store = new Map<string, unknown>();
    new MaintenanceService({
      recentRepo: new RecentQueryRepo(tmp.db, createTempCipher()),
      recentFieldValueRepo: new RecentFieldValueRepo(tmp.db, createTempCipher()),
      auditRepo: new AuditRepo(tmp.db, createTempCipher()),
      agentReadLogRepo: new AgentReadLogRepo(tmp.db, createTempCipher()),
      agentSessionRepo: new AgentSessionRepo(tmp.db, createTempCipher()),
      agentProposalRepo: new AgentProposalRepo(tmp.db, createTempCipher()),
      agentNoteProposalRepo: new AgentNoteProposalRepo(tmp.db, createTempCipher()),
      checkpoint: () => {},
    }).runIfNeeded({
      get: <T>(key: string) => (store.get(key) ?? null) as T | null,
      set: <T>(key: string, value: T) => void store.set(key, value),
    });
    const ids = (tmp.db.prepare('SELECT id FROM agent_sessions ORDER BY id').all() as { id: string }[]).map((r) => r.id);
    expect(ids).toEqual(['ended-89d', 'live-300d']);
  });

  it('the same sweep expires Proposals past their 30 days, and deletes those decided over 90 days ago with their backers', () => {
    const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();
    const insertProposal = (id: string, status: string, decidedAt: string | null, expiresAt: string) => {
      tmp.db
        .prepare(
          `INSERT INTO agent_proposals (id, kind, status, connection_id, connection_name, source_db, source_collection, source_field,
            target_db, target_collection, target_field, pair_key, created_at, decided_at, expires_at)
           VALUES (?, 'reference_rule', ?, 'c', 'prod', 'shop', 'orders', 'customerId', 'shop', 'customers', '_id', ?, ?, ?, ?)`,
        )
        .run(id, status, `pair-${id}`, daysAgo(200), decidedAt, expiresAt);
      tmp.db
        .prepare("INSERT INTO agent_proposal_backers (id, proposal_id, token_id, reason, created_at) VALUES (?, ?, 't', x'01', ?)")
        .run(`b-${id}`, id, daysAgo(200));
    };
    insertProposal('declined-91d', 'declined', daysAgo(91), daysAgo(170));
    insertProposal('accepted-89d', 'accepted', daysAgo(89), daysAgo(170));
    insertProposal('pending-due', 'pending', null, daysAgo(1));
    insertProposal('later-live', 'later', null, new Date(Date.now() + 86_400_000).toISOString());
    const store = new Map<string, unknown>();
    new MaintenanceService({
      recentRepo: new RecentQueryRepo(tmp.db, createTempCipher()),
      recentFieldValueRepo: new RecentFieldValueRepo(tmp.db, createTempCipher()),
      auditRepo: new AuditRepo(tmp.db, createTempCipher()),
      agentReadLogRepo: new AgentReadLogRepo(tmp.db, createTempCipher()),
      agentSessionRepo: new AgentSessionRepo(tmp.db, createTempCipher()),
      agentProposalRepo: new AgentProposalRepo(tmp.db, createTempCipher()),
      agentNoteProposalRepo: new AgentNoteProposalRepo(tmp.db, createTempCipher()),
      checkpoint: () => {},
    }).runIfNeeded({
      get: <T>(key: string) => (store.get(key) ?? null) as T | null,
      set: <T>(key: string, value: T) => void store.set(key, value),
    });
    const rows = tmp.db.prepare('SELECT id, status, decided_at IS NOT NULL AS decided FROM agent_proposals ORDER BY id').all();
    expect(rows).toEqual([
      { id: 'accepted-89d', status: 'accepted', decided: 1 },
      { id: 'later-live', status: 'later', decided: 0 },
      { id: 'pending-due', status: 'expired', decided: 1 },
    ]);
    const backers = (tmp.db.prepare('SELECT proposal_id FROM agent_proposal_backers ORDER BY proposal_id').all() as { proposal_id: string }[]).map((r) => r.proposal_id);
    expect(backers).toEqual(['accepted-89d', 'later-live', 'pending-due']);
  });

  it('the same sweep expires Note Proposals past their 30 days, and deletes those decided over 90 days ago with their lines', () => {
    const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();
    const insertNoteProposal = (id: string, status: string, decidedAt: string | null, expiresAt: string) => {
      tmp.db
        .prepare(
          `INSERT INTO agent_note_proposals (id, status, connection_id, connection_name, db_name, collection, token_id, created_at, updated_at, decided_at, expires_at)
           VALUES (?, ?, 'c', 'prod', 'shop', ?, 't', ?, ?, ?, ?)`,
        )
        .run(id, status, id, daysAgo(200), daysAgo(200), decidedAt, expiresAt);
      tmp.db
        .prepare("INSERT INTO agent_note_proposal_lines (id, proposal_id, field_path, body, status) VALUES (?, ?, 'f', x'01', 'pending')")
        .run(`l-${id}`, id);
    };
    insertNoteProposal('decided-91d', 'decided', daysAgo(91), daysAgo(170));
    insertNoteProposal('expired-89d', 'expired', daysAgo(89), daysAgo(170));
    insertNoteProposal('pending-due', 'pending', null, daysAgo(1));
    insertNoteProposal('later-live', 'later', null, new Date(Date.now() + 86_400_000).toISOString());
    const store = new Map<string, unknown>();
    new MaintenanceService({
      recentRepo: new RecentQueryRepo(tmp.db, createTempCipher()),
      recentFieldValueRepo: new RecentFieldValueRepo(tmp.db, createTempCipher()),
      auditRepo: new AuditRepo(tmp.db, createTempCipher()),
      agentReadLogRepo: new AgentReadLogRepo(tmp.db, createTempCipher()),
      agentSessionRepo: new AgentSessionRepo(tmp.db, createTempCipher()),
      agentProposalRepo: new AgentProposalRepo(tmp.db, createTempCipher()),
      agentNoteProposalRepo: new AgentNoteProposalRepo(tmp.db, createTempCipher()),
      checkpoint: () => {},
    }).runIfNeeded({
      get: <T>(key: string) => (store.get(key) ?? null) as T | null,
      set: <T>(key: string, value: T) => void store.set(key, value),
    });
    const rows = tmp.db.prepare('SELECT id, status, decided_at IS NOT NULL AS decided FROM agent_note_proposals ORDER BY id').all();
    expect(rows).toEqual([
      { id: 'expired-89d', status: 'expired', decided: 1 },
      { id: 'later-live', status: 'later', decided: 0 },
      { id: 'pending-due', status: 'expired', decided: 1 },
    ]);
    const lines = (tmp.db.prepare('SELECT proposal_id FROM agent_note_proposal_lines ORDER BY proposal_id').all() as { proposal_id: string }[]).map((r) => r.proposal_id);
    expect(lines).toEqual(['expired-89d', 'later-live', 'pending-due']);
  });

  it('the sweep deletes audit rows past 90 days and keeps newer ones', () => {
    const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();
    const insertAudit = (id: string, ranAt: string) =>
      tmp.db.prepare(`
        INSERT INTO audit_log (id, connection_id, db_name, collection, op, summary_json, outcome, ran_at, duration_ms)
        VALUES (?, ?, 'mydb', 'items', 'collectionDrop', '{"op":"collectionDrop"}', 'ok', ?, 3)
      `).run(id, CONNECTION_ID, ranAt);
    insertAudit('audit-91d', daysAgo(91));
    insertAudit('audit-89d', daysAgo(89));
    insertAudit('audit-now', daysAgo(0));
    const store = new Map<string, unknown>();
    const appState = {
      get: <T>(key: string) => (store.get(key) ?? null) as T | null,
      set: <T>(key: string, value: T) => void store.set(key, value),
    };

    new MaintenanceService({ recentRepo: new RecentQueryRepo(tmp.db, createTempCipher()), recentFieldValueRepo: new RecentFieldValueRepo(tmp.db, createTempCipher()), auditRepo: new AuditRepo(tmp.db, createTempCipher()), agentReadLogRepo: new AgentReadLogRepo(tmp.db, createTempCipher()),
      agentSessionRepo: new AgentSessionRepo(tmp.db, createTempCipher()),
      agentProposalRepo: new AgentProposalRepo(tmp.db, createTempCipher()),
      agentNoteProposalRepo: new AgentNoteProposalRepo(tmp.db, createTempCipher()), checkpoint: () => {} }).runIfNeeded(appState);

    const ids = (tmp.db.prepare('SELECT id FROM audit_log ORDER BY id').all() as { id: string }[]).map((r) => r.id);
    expect(ids).toEqual(['audit-89d', 'audit-now']);
  });

  describe('RecentFieldValueRepo.deleteOlderThan + MaintenanceService.purgeExpired', () => {
    const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();
    // Through the repo: the column only accepts sealed cells.
    const insertFieldValue = (id: string, value: string, lastUsedAt: string) =>
      new RecentFieldValueRepo(tmp.db, createTempCipher()).upsert({
        id, connectionId: CONNECTION_ID, dbName: 'mydb', collection: 'items', field: 'status', value, valType: 'string', lastUsedAt,
      });

    it('deleteOlderThan removes rows older than the threshold and keeps newer rows', () => {
      const repo = new RecentFieldValueRepo(tmp.db, createTempCipher());
      insertFieldValue('old-91d', 'value-old-91', daysAgo(91));
      insertFieldValue('old-31d', 'value-old-31', daysAgo(31));
      insertFieldValue('fresh-1d', 'value-fresh', daysAgo(1));

      const deleted = repo.deleteOlderThan(30);
      expect(deleted).toBe(2);

      expect(repo.list({ connectionId: CONNECTION_ID, dbName: 'mydb', collection: 'items', field: 'status' }).map((r) => r.id)).toEqual(['fresh-1d']);
    });

    it('MaintenanceService.runIfNeeded calls deleteOlderThan on recent_field_values', () => {
      const queryRepo = new RecentQueryRepo(tmp.db, createTempCipher());
      const fieldValueRepo = new RecentFieldValueRepo(tmp.db, createTempCipher());
      insertFieldValue('field-31d', 'value-31', daysAgo(31));
      insertFieldValue('field-fresh', 'value-fresh', daysAgo(1));

      const store = new Map<string, unknown>();
      const appState = {
        get: <T>(key: string) => (store.get(key) ?? null) as T | null,
        set: <T>(key: string, value: T) => {
          store.set(key, value);
        },
      };

      new MaintenanceService({ recentRepo: queryRepo, recentFieldValueRepo: fieldValueRepo, auditRepo: new AuditRepo(tmp.db, createTempCipher()), agentReadLogRepo: new AgentReadLogRepo(tmp.db, createTempCipher()),
      agentSessionRepo: new AgentSessionRepo(tmp.db, createTempCipher()),
      agentProposalRepo: new AgentProposalRepo(tmp.db, createTempCipher()),
      agentNoteProposalRepo: new AgentNoteProposalRepo(tmp.db, createTempCipher()), checkpoint: () => {} }).runIfNeeded(appState);

      const remaining = fieldValueRepo.list({ connectionId: CONNECTION_ID, dbName: 'mydb', collection: 'items', field: 'status' });
      expect(remaining.map((r) => r.id)).toEqual(['field-fresh']);
    });
  });
});
