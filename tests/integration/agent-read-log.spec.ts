import { randomUUID } from 'node:crypto';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import type { AgentCallsQuery, AgentSessionsQuery } from '@shared/types';
import {
  AgentReadLogRepo,
  capErrorMessage,
  capRequestJson,
  ERROR_MESSAGE_MAX_BYTES,
  REQUEST_JSON_MAX_BYTES,
  type AgentReadLogEntry,
} from '../../electron/db/repositories/AgentReadLogRepo';
import { AgentSessionRepo, type AgentSessionEntry } from '../../electron/db/repositories/AgentSessionRepo';
import { sessionSortKey } from '../../electron/agent/callQuery';
import { createTempCipher, createTempDb, cellType, type TempDb } from '../helpers/db';
import { createAgentHarness, type AgentHarness } from '../helpers/agentHarness';
import { connectAgent, textOf, type AgentConnection } from '../helpers/agentSocket';

interface LogRow {
  id: string;
  ts: string;
  token_id: string | null;
  token_name: string | null;
  client_name: string | null;
  client_version: string | null;
  connection_id: string | null;
  connection_name: string | null;
  database: string | null;
  collection: string | null;
  tool: string;
  request_json: Buffer | null;
  server_code: number | null;
  code_name: string | null;
  error_message: Buffer | null;
  doc_count: number;
  bytes: number;
  duration_ms: number;
  outcome: string;
  truncated: number;
}

function entry(over: Partial<AgentReadLogEntry> = {}): AgentReadLogEntry {
  return {
    ts: new Date().toISOString(),
    tokenId: null,
    tokenName: null,
    clientName: null,
    clientVersion: null,
    connectionId: null,
    connectionName: null,
    database: null,
    collection: null,
    tool: 'find',
    requestJson: '{"filter":{"ssn":"123-45-6789"}}',
    docCount: 0,
    bytes: 0,
    durationMs: 1,
    outcome: 'ok',
    truncated: false,
    ...over,
  };
}

describe('Agent Read Log', () => {
  let h: AgentHarness | null = null;
  let agent: AgentConnection | null = null;

  afterEach(async () => {
    await agent?.close().catch(() => undefined);
    agent = null;
    await h?.cleanup();
    h = null;
  });

  async function start() {
    h = createAgentHarness();
    h.addConnection('c1', 'Orders', { shared: true, status: 'connected' });
    const { token, info } = h.svc.addToken('Claude Code, laptop');
    const path = await h.enable();
    agent = await connectAgent(path, token);
    return { h, info, agent };
  }

  const rows = (db: AgentHarness['tmp']['db']) => db.prepare('SELECT * FROM agent_read_log ORDER BY ts, rowid').all() as LogRow[];

  it('writes one row per call, refusals included, with who asked and what', async () => {
    const { h, info, agent } = await start();
    await agent.client.callTool({ name: 'list_connections', arguments: {} });
    await agent.client.callTool({ name: 'list_connections', arguments: { unexpected: 1 } });
    await agent.client.callTool({ name: 'no_such_tool', arguments: { connectionId: 'c1', database: 'shop', collection: 'orders' } });

    const log = rows(h.tmp.db);
    expect(log.map((r) => [r.tool, r.outcome])).toEqual([
      ['list_connections', 'ok'],
      ['list_connections', 'INVALID_INPUT'],
      ['no_such_tool', 'INVALID_INPUT'],
    ]);
    expect(log[0]).toMatchObject({
      token_id: info.id,
      token_name: 'Claude Code, laptop',
      client_name: 'spec-client',
      client_version: '9.9',
      connection_id: null,
      doc_count: 1,
      truncated: 0,
    });
    expect(log[0]!.bytes).toBeGreaterThan(0);
    expect(log[0]!.duration_ms).toBeGreaterThanOrEqual(0);
    // A refused call still records what it named, and the Connection's name as it was then.
    expect(log[2]).toMatchObject({ connection_id: 'c1', connection_name: 'Orders', database: 'shop', collection: 'orders', doc_count: 0 });
    expect(h.svc.sessionReadCount).toBe(3);
  });

  it('cuts what the client calls itself before it reaches a log row', async () => {
    h = createAgentHarness();
    h.addConnection('c1', 'Orders', { shared: true, status: 'connected' });
    const { token } = h.svc.addToken('Claude Code');
    const path = await h.enable();
    agent = await connectAgent(path, token, { name: 'n'.repeat(500), version: 'v'.repeat(500) });
    await agent.client.callTool({ name: 'list_connections', arguments: {} });
    const [row] = rows(h.tmp.db);
    expect(row!.client_name).toBe('n'.repeat(128));
    expect(row!.client_version).toBe('v'.repeat(128));
  });

  it('records a refused call whose token vanished under a live session, then ends the session', async () => {
    const { h, info, agent } = await start();
    // Deleted behind the service's back, so only the per-call re-check can notice.
    h.tokenRepo.deleteById(info.id);
    const result = await agent.client.callTool({ name: 'list_connections', arguments: {} });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/^ACCESS_OFF: /);
    await agent.closed;
    expect(rows(h.tmp.db).map((r) => [r.tool, r.outcome, r.token_name])).toEqual([['list_connections', 'ACCESS_OFF', 'Claude Code, laptop']]);
  });

  it('seals request_json at rest and keeps the literals out of the file', async () => {
    const { h, agent } = await start();
    await agent.client.callTool({ name: 'list_connections', arguments: { filter: { ssn: '123-45-6789' } } });
    const [row] = rows(h.tmp.db);
    expect(cellType(h.tmp.db, 'agent_read_log', 'request_json', row!.id)).toBe('blob');
    expect(row!.request_json!.includes(Buffer.from('123-45-6789'))).toBe(false);
    const cipher = createTempCipher();
    expect(cipher.open('agent_read_log', 'request_json', row!.id, row!.request_json!)).toBe('{"filter":{"ssn":"123-45-6789"}}');
  });

  it('stores the exact error text the Agent got, sealed, and pushes the code fields without it', async () => {
    const { h, agent } = await start();
    const shop = '2b1f6a3e-6f0e-4c1e-9b7a-0d6f7b5e9a11';
    h.addConnection(shop, 'Shop', { shared: true, status: 'connected' });
    // Shared and open, but the fake pool cannot open a client: UNREACHABLE.
    const result = await agent.client.callTool({ name: 'find', arguments: { connectionId: shop, database: 'shop', collection: 'customer_ssn' } });
    const told = textOf(result);
    expect(told).toMatch(/^UNREACHABLE: /);
    const [row] = rows(h.tmp.db);
    expect(row).toMatchObject({ outcome: 'UNREACHABLE', server_code: null, code_name: null });
    expect(cellType(h.tmp.db, 'agent_read_log', 'error_message', row!.id)).toBe('blob');
    const cipher = createTempCipher();
    expect(cipher.open('agent_read_log', 'error_message', row!.id, row!.error_message!)).toBe(told);
    expect(h.svc.listCalls({ outcome: 'failed', limit: 10 })).toEqual([expect.objectContaining({ id: row!.id, errorMessage: told })]);
    // The live feed knows the codes and nothing of the text.
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]).toMatchObject({ outcome: 'UNREACHABLE', serverCode: null, codeName: null });
    expect(h.calls[0]).not.toHaveProperty('errorMessage');
  });

  it('stores no error text on an ok row', async () => {
    const { h, agent } = await start();
    await agent.client.callTool({ name: 'list_connections', arguments: {} });
    const [row] = rows(h.tmp.db);
    expect(row).toMatchObject({ outcome: 'ok', server_code: null, code_name: null, error_message: null });
  });

  it('survives the deletion of its Connection and its token', async () => {
    const { h, info, agent } = await start();
    await agent.client.callTool({ name: 'list_connections', arguments: { connectionId: 'c1' } });
    h.tmp.db.prepare("DELETE FROM connections WHERE id = 'c1'").run();
    h.tokenRepo.deleteById(info.id);
    const [row] = rows(h.tmp.db);
    expect(row).toMatchObject({ connection_id: 'c1', connection_name: 'Orders', token_id: info.id, token_name: 'Claude Code, laptop' });
  });

  it('fails closed: a row that cannot be written returns INTERNAL and no data', async () => {
    const { h, agent } = await start();
    vi.spyOn(h.readLogRepo, 'insert').mockImplementation(() => {
      throw new Error('disk full: Orders');
    });
    const result = await agent.client.callTool({ name: 'list_connections', arguments: {} });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toBeUndefined();
    const text = textOf(result);
    expect(text).toMatch(/^INTERNAL: L'Atelier could not record this call in its Agent Read Log, so it returned no data\. Not caused by your query\.$/);
    expect(text).not.toContain('Orders');
    expect(text).not.toContain('disk full');
    expect(h.svc.sessionReadCount).toBe(0);
    expect(h.log.error).toHaveBeenCalledWith('agent', expect.stringContaining('Agent Read Log'), expect.anything());
  });

  it('counts a read only once its row is written', async () => {
    const { h, agent } = await start();
    await agent.client.callTool({ name: 'list_connections', arguments: {} });
    expect(h.svc.sessionReadCount).toBe(1);
  });

  it('prunes rows older than 90 days and keeps the rest', () => {
    h = createAgentHarness();
    const day = 86_400_000;
    h.readLogRepo.insert(entry({ ts: new Date(Date.now() - 91 * day).toISOString() }));
    h.readLogRepo.insert(entry({ ts: new Date(Date.now() - 89 * day).toISOString() }));
    expect(h.readLogRepo.deleteOlderThan(90)).toBe(1);
    expect(h.readLogRepo.count()).toBe(1);
  });

  it('rejects an outcome that is not ok or a known code, and writes nothing', () => {
    h = createAgentHarness();
    expect(() => h!.readLogRepo.insert(entry({ outcome: 'MADE_UP' as never }))).toThrow(/outcome/);
    expect(h.readLogRepo.count()).toBe(0);
  });

  it('stores a null request as null and an object request sealed', () => {
    h = createAgentHarness();
    const none = h.readLogRepo.insert(entry({ requestJson: null }));
    expect(cellType(h.tmp.db, 'agent_read_log', 'request_json', none)).toBe('null');
    const some = h.readLogRepo.insert(entry());
    expect(cellType(h.tmp.db, 'agent_read_log', 'request_json', some)).toBe('blob');
  });

  it('refuses a plaintext cell planted in request_json', () => {
    h = createAgentHarness();
    const id = h.readLogRepo.insert(entry());
    h.tmp.db.prepare('UPDATE agent_read_log SET request_json = ? WHERE id = ?').run('planted', id);
    const planted = h.tmp.db.prepare('SELECT request_json FROM agent_read_log WHERE id = ?').get(id) as { request_json: string };
    expect(() => createTempCipher().open('agent_read_log', 'request_json', id, planted.request_json)).toThrow(/decrypted/);
  });
});

describe('capRequestJson', () => {
  it('leaves a request of up to 16 KiB alone', () => {
    const exact = JSON.stringify({ a: 'x'.repeat(REQUEST_JSON_MAX_BYTES - 8) });
    expect(Buffer.byteLength(exact)).toBe(REQUEST_JSON_MAX_BYTES);
    expect(capRequestJson(exact)).toBe(exact);
  });

  it('replaces a larger request with a marker holding its size and head', () => {
    const big = JSON.stringify({ a: 'y'.repeat(REQUEST_JSON_MAX_BYTES) });
    const capped = JSON.parse(capRequestJson(big)) as { truncated: boolean; bytes: number; head: string };
    expect(capped.truncated).toBe(true);
    expect(capped.bytes).toBe(Buffer.byteLength(big));
    expect(capped.head).toBe(big.slice(0, 16_000));
  });

  it('keeps the marker under the cap even when the head is full of characters JSON must escape', () => {
    const big = JSON.stringify({ a: '"\\\n'.repeat(REQUEST_JSON_MAX_BYTES) });
    const capped = capRequestJson(big);
    expect(Buffer.byteLength(capped)).toBeLessThanOrEqual(REQUEST_JSON_MAX_BYTES);
    const parsed = JSON.parse(capped) as { truncated: boolean; bytes: number; head: string };
    expect(parsed.truncated).toBe(true);
    expect(parsed.bytes).toBe(Buffer.byteLength(big));
    expect(big.startsWith(parsed.head)).toBe(true);
  });

  it('counts bytes, not characters', () => {
    const wide = 'é'.repeat(REQUEST_JSON_MAX_BYTES / 2);
    expect(wide.length).toBe(REQUEST_JSON_MAX_BYTES / 2);
    expect(JSON.parse(capRequestJson(wide + 'é')).truncated).toBe(true);
  });
});

describe('AgentReadLogRepo.insert size cap', () => {
  it('stores an oversized request as the marker', () => {
    const h = createAgentHarness();
    try {
      const repo = new AgentReadLogRepo(h.tmp.db, createTempCipher());
      const id = repo.insert(entry({ requestJson: JSON.stringify({ pipeline: 'z'.repeat(40_000) }) }));
      const cell = (h.tmp.db.prepare('SELECT request_json FROM agent_read_log WHERE id = ?').get(id) as { request_json: Buffer }).request_json;
      const plain = createTempCipher().open('agent_read_log', 'request_json', id, cell);
      expect(Buffer.byteLength(plain)).toBeLessThanOrEqual(REQUEST_JSON_MAX_BYTES);
      expect(JSON.parse(plain)).toMatchObject({ truncated: true });
    } finally {
      void h.cleanup();
    }
  });
});

describe('AgentReadLogRepo.listCalls', () => {
  let tmp: TempDb;
  let repo: AgentReadLogRepo;

  beforeEach(() => {
    tmp = createTempDb();
    repo = new AgentReadLogRepo(tmp.db, createTempCipher());
  });
  afterEach(() => tmp.cleanup());

  const all = (over: Partial<AgentCallsQuery> = {}) => repo.listCalls({ outcome: 'all', limit: 200, ...over });

  it('returns every column, camelCase, with the session and the request opened for this answer', () => {
    const id = repo.insert(
      entry({
        sessionId: 's1',
        ts: '2026-11-27T10:00:00.000Z',
        tokenId: 't1',
        tokenName: 'Claude',
        clientName: 'claude-code',
        clientVersion: '2.1',
        connectionId: 'c1',
        connectionName: 'prod',
        database: 'shop',
        collection: 'orders',
        tool: 'find',
        docCount: 3,
        bytes: 120,
        durationMs: 9,
        truncated: true,
      }),
    );
    expect(all()).toEqual([
      {
        id,
        sessionId: 's1',
        ts: '2026-11-27T10:00:00.000Z',
        tokenId: 't1',
        tokenName: 'Claude',
        clientName: 'claude-code',
        clientVersion: '2.1',
        connectionId: 'c1',
        connectionName: 'prod',
        database: 'shop',
        collection: 'orders',
        tool: 'find',
        docCount: 3,
        bytes: 120,
        durationMs: 9,
        outcome: 'ok',
        serverCode: null,
        codeName: null,
        truncated: true,
        appliedLimits: null,
        errorMessage: null,
        request: '{"filter":{"ssn":"123-45-6789"}}',
        requestTruncated: false,
        resultSummary: null,
      },
    ]);
    // Still sealed at rest: only the answer holds the text.
    expect(cellType(tmp.db, 'agent_read_log', 'request_json', id)).toBe('blob');
  });

  it.each([
    [['limit'], 'limit'],
    [['bytes'], 'bytes'],
    [['limit', 'bytes'], 'limit,bytes'],
    [['bytes', 'limit'], 'limit,bytes'],
  ] as const)('stores the limits %j that cut a result as %s and reads them back in the list', (limits, stored) => {
    const id = repo.insert(entry({ truncated: true, appliedLimits: [...limits] }));
    const row = tmp.db.prepare('SELECT applied_limits FROM agent_read_log WHERE id = ?').get(id) as { applied_limits: string };
    expect(row.applied_limits).toBe(stored);
    expect(all()[0]!.appliedLimits).toEqual(stored.split(','));
  });

  it('stores null, and reads null, for a result that was not cut or whose reason is not known', () => {
    repo.insert(entry({ truncated: false, appliedLimits: [] }));
    repo.insert(entry({ truncated: true }));
    repo.insert(entry({ truncated: true, appliedLimits: null }));
    expect(tmp.db.prepare('SELECT applied_limits FROM agent_read_log').all()).toEqual([
      { applied_limits: null },
      { applied_limits: null },
      { applied_limits: null },
    ]);
    expect(all().map((r) => r.appliedLimits)).toEqual([null, null, null]);
  });

  it('reads the reason on a summary read too, which leaves out the sealed cells', () => {
    repo.insert(entry({ truncated: true, appliedLimits: ['bytes'] }));
    const [row] = repo.listCalls({ outcome: 'all', fields: 'summary', limit: 10 });
    expect(row).toMatchObject({ appliedLimits: ['bytes'], request: null, errorMessage: null });
  });

  it('gives a row written outside a session a null session, and a null request as null', () => {
    repo.insert(entry({ requestJson: null }));
    expect(all()).toEqual([expect.objectContaining({ sessionId: null, request: null, requestTruncated: false })]);
  });

  it('flags a request stored as the over-cap marker', () => {
    repo.insert(entry({ requestJson: JSON.stringify({ pipeline: 'z'.repeat(40_000) }) }));
    const [row] = all();
    expect(row!.requestTruncated).toBe(true);
    expect(JSON.parse(row!.request!)).toMatchObject({ truncated: true });
  });

  it('does not flag an Agent request that merely says truncated', () => {
    repo.insert(entry({ requestJson: '{"truncated":true,"bytes":99999,"head":"x","x":1}' }));
    expect(all()[0]!.requestTruncated).toBe(false);
  });

  it('reads a request that cannot be opened as none, and keeps the other rows', () => {
    const good = repo.insert(entry({ ts: '2026-11-27T10:00:01.000Z' }));
    const bad = repo.insert(entry({ ts: '2026-11-27T10:00:00.000Z' }));
    // A cell sealed for another row: authentic, but bound to the wrong id.
    const other = (tmp.db.prepare('SELECT request_json FROM agent_read_log WHERE id = ?').get(good) as { request_json: Buffer }).request_json;
    tmp.db.prepare('UPDATE agent_read_log SET request_json = ? WHERE id = ?').run(other, bad);
    expect(all().map((r) => [r.id, r.request === null])).toEqual([
      [good, false],
      [bad, true],
    ]);
  });

  describe('error detail (X27 §17.3)', () => {
    const TEXT = 'DB_ERROR: The database rejected the operation. (server code 2 BadValue) Hint: check the field names you typed: customer_ssn';

    it('stores the server code, the code name and the error text, the text sealed at rest', () => {
      const id = repo.insert(entry({ outcome: 'DB_ERROR', serverCode: 2, codeName: 'BadValue', errorMessage: TEXT }));
      const raw = tmp.db.prepare('SELECT server_code, code_name, error_message FROM agent_read_log WHERE id = ?').get(id) as {
        server_code: number;
        code_name: string;
        error_message: Buffer;
      };
      expect(raw.server_code).toBe(2);
      expect(raw.code_name).toBe('BadValue');
      expect(cellType(tmp.db, 'agent_read_log', 'error_message', id)).toBe('blob');
      expect(raw.error_message.toString('latin1')).not.toContain('customer_ssn');
      expect(raw.error_message.toString('latin1')).not.toContain('BadValue');
      expect(all()).toEqual([expect.objectContaining({ id, outcome: 'DB_ERROR', serverCode: 2, codeName: 'BadValue', errorMessage: TEXT })]);
    });

    it('leaves all three null when none is given, on an ok row, and treats an absent field as null', () => {
      const id = repo.insert(entry());
      expect(tmp.db.prepare('SELECT server_code, code_name, error_message FROM agent_read_log WHERE id = ?').get(id)).toEqual({
        server_code: null,
        code_name: null,
        error_message: null,
      });
      expect(all()[0]).toMatchObject({ serverCode: null, codeName: null, errorMessage: null });
    });

    it('stores an error with a text and no server code, and an empty text as a sealed empty one', () => {
      repo.insert(entry({ ts: '2026-11-27T10:00:01.000Z', outcome: 'NOT_SHARED', serverCode: null, codeName: null, errorMessage: 'NOT_SHARED: x' }));
      repo.insert(entry({ ts: '2026-11-27T10:00:00.000Z', outcome: 'INTERNAL', errorMessage: '' }));
      expect(all().map((r) => [r.outcome, r.serverCode, r.codeName, r.errorMessage])).toEqual([
        ['NOT_SHARED', null, null, 'NOT_SHARED: x'],
        ['INTERNAL', null, null, ''],
      ]);
    });

    it('reads an error text that cannot be opened as none, and keeps the row and the other rows', () => {
      const good = repo.insert(entry({ ts: '2026-11-27T10:00:01.000Z', outcome: 'TIMEOUT', errorMessage: 'TIMEOUT: a' }));
      const bad = repo.insert(entry({ ts: '2026-11-27T10:00:00.000Z', outcome: 'TIMEOUT', errorMessage: 'TIMEOUT: b' }));
      const other = (tmp.db.prepare('SELECT error_message FROM agent_read_log WHERE id = ?').get(good) as { error_message: Buffer }).error_message;
      tmp.db.prepare('UPDATE agent_read_log SET error_message = ? WHERE id = ?').run(other, bad);
      expect(all().map((r) => [r.id, r.outcome, r.errorMessage])).toEqual([
        [good, 'TIMEOUT', 'TIMEOUT: a'],
        [bad, 'TIMEOUT', null],
      ]);
    });

    it('refuses a plaintext cell planted in the sealed column, as an unreadable one', () => {
      const id = repo.insert(entry({ outcome: 'TIMEOUT', errorMessage: 'TIMEOUT: a' }));
      tmp.db.prepare("UPDATE agent_read_log SET error_message = 'planted' WHERE id = ?").run(id);
      expect(all()[0]).toMatchObject({ id, errorMessage: null });
    });

    it('caps the text at 4 KiB on a character boundary and keeps a short one whole', () => {
      expect(capErrorMessage('short')).toBe('short');
      const exact = 'a'.repeat(ERROR_MESSAGE_MAX_BYTES);
      expect(capErrorMessage(exact)).toBe(exact);
      expect(capErrorMessage(exact + 'b')).toBe(exact);
      // Two-byte characters: 2,048 fit exactly, one more is dropped whole.
      const twoByte = 'é'.repeat(ERROR_MESSAGE_MAX_BYTES / 2 + 1);
      expect(capErrorMessage(twoByte)).toBe('é'.repeat(ERROR_MESSAGE_MAX_BYTES / 2));
      // A cut that would fall inside a three-byte or four-byte character steps back to its start.
      const shifted = 'a' + '€'.repeat(2_000);
      const cut = capErrorMessage(shifted);
      expect(Buffer.byteLength(cut)).toBeLessThanOrEqual(ERROR_MESSAGE_MAX_BYTES);
      expect(cut).toBe('a' + '€'.repeat(1_365));
      expect(cut).not.toContain('\uFFFD');
      const emoji = 'ab' + '😀'.repeat(2_000);
      expect(capErrorMessage(emoji)).toBe('ab' + '😀'.repeat(1_023));
    });

    it('stores a text over the cap capped', () => {
      repo.insert(entry({ outcome: 'INTERNAL', errorMessage: 'x'.repeat(10_000) }));
      expect(all()[0]!.errorMessage).toBe('x'.repeat(ERROR_MESSAGE_MAX_BYTES));
    });
  });

  it('filters by session, token, Connection, database, collection and tool', () => {
    const base = { ts: '2026-11-27T10:00:00.000Z' };
    const a = repo.insert(entry({ ...base, sessionId: 's1', tokenId: 't1', connectionId: 'c1', database: 'd1', collection: 'k1', tool: 'find' }));
    const b = repo.insert(entry({ ...base, sessionId: 's2', tokenId: 't2', connectionId: 'c2', database: 'd2', collection: 'k2', tool: 'count' }));
    const ids = (q: Partial<AgentCallsQuery>) => all(q).map((r) => r.id);
    expect(ids({ sessionId: 's1' })).toEqual([a]);
    expect(ids({ tokenId: 't2' })).toEqual([b]);
    expect(ids({ connectionId: 'c1' })).toEqual([a]);
    expect(ids({ database: 'd2' })).toEqual([b]);
    expect(ids({ collection: 'k1' })).toEqual([a]);
    expect(ids({ tool: 'count' })).toEqual([b]);
    expect(ids({ database: 'd1', collection: 'k2' })).toEqual([]);
    expect(ids({}).sort((x, y) => x.localeCompare(y))).toEqual([a, b].sort((x, y) => x.localeCompare(y)));
  });

  it('filters ok, refused and failed; the asking round of a paused call is none of them', () => {
    const ok = repo.insert(entry({ ts: '2026-11-27T10:00:05.000Z', outcome: 'ok' }));
    const notOpen = repo.insert(entry({ ts: '2026-11-27T10:00:04.000Z', outcome: 'NOT_OPEN' }));
    const timeout = repo.insert(entry({ ts: '2026-11-27T10:00:03.000Z', outcome: 'TIMEOUT' }));
    const asking = repo.insert(entry({ ts: '2026-11-27T10:00:02.000Z', outcome: 'INPUT_REQUIRED' }));
    const off = repo.insert(entry({ ts: '2026-11-27T10:00:01.000Z', outcome: 'ACCESS_OFF' }));
    const db = repo.insert(entry({ ts: '2026-11-27T10:00:00.000Z', outcome: 'DB_ERROR' }));
    expect(all({ outcome: 'ok' }).map((r) => r.id)).toEqual([ok]);
    expect(all({ outcome: 'refused' }).map((r) => r.id)).toEqual([notOpen, off]);
    expect(all({ outcome: 'failed' }).map((r) => r.id)).toEqual([timeout, db]);
    expect(all({ outcome: 'all' }).map((r) => r.id)).toEqual([ok, notOpen, timeout, asking, off, db]);
  });

  it('files a row of an outcome this version does not know under failed, never refused', () => {
    // A later version may write a code this one cannot classify: the CHECK-free column holds it, so the filters must too.
    const id = repo.insert(entry({ outcome: 'ok' }));
    tmp.db.prepare("UPDATE agent_read_log SET outcome = 'FUTURE_CODE' WHERE id = ?").run(id);
    expect(all({ outcome: 'failed' }).map((r) => r.id)).toEqual([id]);
    expect(all({ outcome: 'refused' })).toEqual([]);
  });

  it('pages newest first on (ts, id) with no gap and no repeat, rows sharing a ts included', () => {
    const ids: string[] = [];
    for (let i = 0; i < 25; i++) {
      // Five rows per timestamp, so most page edges fall inside a run of equal ts.
      ids.push(repo.insert(entry({ ts: new Date(Date.UTC(2026, 10, 27, 10, 0, Math.floor(i / 5))).toISOString() })));
    }
    const seen: string[] = [];
    let before: AgentCallsQuery['before'];
    for (;;) {
      const page = repo.listCalls({ outcome: 'all', limit: 7, ...(before ? { before } : {}) });
      seen.push(...page.map((r) => r.id));
      if (page.length < 7) break;
      const last = page.at(-1)!;
      before = { ts: last.ts, id: last.id };
    }
    const expected = tmp.db.prepare('SELECT id FROM agent_read_log ORDER BY ts DESC, id DESC').all() as { id: string }[];
    expect(seen).toEqual(expected.map((r) => r.id));
    expect(new Set(seen).size).toBe(25);
  });

  it('caps the page at the limit', () => {
    for (let i = 0; i < 5; i++) repo.insert(entry());
    expect(repo.listCalls({ outcome: 'all', limit: 2 })).toHaveLength(2);
  });

  it('keeps only rows at or after since, the row on the boundary included, and pages inside that window', () => {
    const old = repo.insert(entry({ ts: '2026-11-27T09:59:59.999Z' }));
    const edge = repo.insert(entry({ ts: '2026-11-27T10:00:00.000Z' }));
    const newer = repo.insert(entry({ ts: '2026-11-27T10:00:01.000Z' }));
    const since = '2026-11-27T10:00:00.000Z';
    expect(all({ since }).map((r) => r.id)).toEqual([newer, edge]);
    expect(all({ since }).map((r) => r.id)).not.toContain(old);
    const first = repo.listCalls({ outcome: 'all', limit: 1, since });
    const second = repo.listCalls({ outcome: 'all', limit: 5, since, before: { ts: first[0]!.ts, id: first[0]!.id } });
    expect(second.map((r) => r.id)).toEqual([edge]);
    expect(all({ since: '2026-11-27T10:00:02.000Z' })).toEqual([]);
  });
});

describe('AgentReadLogRepo.callFacets', () => {
  let tmp: TempDb;
  let repo: AgentReadLogRepo;

  beforeEach(() => {
    tmp = createTempDb();
    repo = new AgentReadLogRepo(tmp.db, createTempCipher());
  });
  afterEach(() => tmp.cleanup());

  it('is empty for an empty log', () => {
    expect(repo.callFacets()).toEqual({ connections: [], tools: [], agents: [] });
  });

  it('lists each Connection once with the name on its newest row, so a renamed or deleted one reads as it last did', () => {
    repo.insert(entry({ ts: '2026-11-27T10:00:00.000Z', connectionId: 'c1', connectionName: 'Shop (old name)' }));
    repo.insert(entry({ ts: '2026-11-27T10:00:02.000Z', connectionId: 'c1', connectionName: 'Shop' }));
    repo.insert(entry({ ts: '2026-11-27T10:00:01.000Z', connectionId: 'c1', connectionName: 'Shop (older than the newest)' }));
    repo.insert(entry({ ts: '2026-11-27T10:00:03.000Z', connectionId: 'c2', connectionName: null }));
    // A row with no Connection names none.
    repo.insert(entry({ ts: '2026-11-27T10:00:04.000Z', connectionId: null, connectionName: 'Orphan' }));
    expect(repo.callFacets().connections).toEqual([
      { id: 'c2', name: null },
      { id: 'c1', name: 'Shop' },
    ]);
  });

  it('breaks a tie between rows sharing a time on id, newest id first', () => {
    const ts = '2026-11-27T10:00:00.000Z';
    repo.insert(entry({ ts, connectionId: 'c1', connectionName: 'a' }));
    repo.insert(entry({ ts, connectionId: 'c1', connectionName: 'b' }));
    const newest = tmp.db.prepare('SELECT connection_name AS n FROM agent_read_log ORDER BY ts DESC, id DESC LIMIT 1').get() as { n: string };
    expect(repo.callFacets().connections).toEqual([{ id: 'c1', name: newest.n }]);
  });

  it('lists each tool once, sorted, and counts refused and failed calls too', () => {
    repo.insert(entry({ tool: 'find' }));
    repo.insert(entry({ tool: 'find' }));
    repo.insert(entry({ tool: 'aggregate', outcome: 'NOT_OPEN' }));
    repo.insert(entry({ tool: 'count', outcome: 'TIMEOUT' }));
    expect(repo.callFacets().tools).toEqual(['aggregate', 'count', 'find']);
  });

  it('lists each Agent once with the name on its newest row, marking one whose token is gone as revoked', () => {
    const addToken = tmp.db.prepare('INSERT INTO agent_tokens (id, name, token_hash, created_at) VALUES (?, ?, ?, ?)');
    addToken.run('t-live', 'laptop', 'hash-live', '2026-11-27T09:00:00.000Z');
    repo.insert(entry({ ts: '2026-11-27T10:00:00.000Z', tokenId: 't-live', tokenName: 'laptop (old name)' }));
    repo.insert(entry({ ts: '2026-11-27T10:00:02.000Z', tokenId: 't-live', tokenName: 'laptop' }));
    repo.insert(entry({ ts: '2026-11-27T10:00:03.000Z', tokenId: 't-gone', tokenName: 'ci-bot' }));
    // A refusal before any token was known names no Agent.
    repo.insert(entry({ ts: '2026-11-27T10:00:04.000Z', tokenId: null, tokenName: null }));
    expect(repo.callFacets().agents).toEqual([
      { id: 't-gone', name: 'ci-bot', revoked: true },
      { id: 't-live', name: 'laptop', revoked: false },
    ]);
  });

  it('reads the Agents through the token index, with no scan or temp sort for the grouping', () => {
    const plan = (
      tmp.db
        .prepare(`EXPLAIN QUERY PLAN SELECT token_id, MAX(ts) FROM agent_read_log WHERE token_id IS NOT NULL GROUP BY token_id`)
        .all() as Array<{ detail: string }>
    )
      .map((r) => r.detail)
      .join('\n');
    expect(plan).toContain('idx_agent_read_log_token');
    expect(plan).not.toContain('TEMP B-TREE');
    const nameLookup = (
      tmp.db
        .prepare(`EXPLAIN QUERY PLAN SELECT token_name FROM agent_read_log WHERE token_id = 't1' ORDER BY ts DESC, id DESC LIMIT 1`)
        .all() as Array<{ detail: string }>
    )
      .map((r) => r.detail)
      .join('\n');
    expect(nameLookup).toContain('idx_agent_read_log_token');
    expect(nameLookup).not.toContain('TEMP B-TREE');
  });

  it('answers at most 500 Connections, the most recently active ones, and at most 64 tools', () => {
    const insert = tmp.db.prepare(
      "INSERT INTO agent_read_log (id, ts, tool, doc_count, bytes, duration_ms, outcome, truncated, connection_id, connection_name) VALUES (?, ?, ?, 0, 0, 1, 'ok', 0, ?, ?)",
    );
    tmp.db.transaction(() => {
      for (let i = 0; i < 520; i++) {
        const ts = new Date(Date.UTC(2026, 10, 27, 10, 0, 0, i)).toISOString();
        insert.run(randomUUID(), ts, `tool-${String(i % 70).padStart(2, '0')}`, `conn-${String(i).padStart(3, '0')}`, `Name ${i}`);
      }
    })();
    const { connections, tools } = repo.callFacets();
    expect(connections).toHaveLength(500);
    expect(connections[0]!.id).toBe('conn-519');
    expect(connections.map((c) => c.id)).not.toContain('conn-019');
    expect(connections.map((c) => c.id)).toContain('conn-020');
    expect(tools).toHaveLength(64);
    expect(tools[0]).toBe('tool-00');
  });
});

describe('AgentSessionRepo', () => {
  let tmp: TempDb;
  let repo: AgentSessionRepo;
  let logRepo: AgentReadLogRepo;

  beforeEach(() => {
    tmp = createTempDb();
    repo = new AgentSessionRepo(tmp.db, createTempCipher());
    logRepo = new AgentReadLogRepo(tmp.db, createTempCipher());
  });
  afterEach(() => tmp.cleanup());

  const session = (over: Partial<AgentSessionEntry> = {}): AgentSessionEntry => ({
    id: randomUUID(),
    tokenId: 't1',
    tokenName: 'Claude',
    clientName: null,
    clientVersion: null,
    folder: '/Users/ann/Projects/shop',
    startedAt: '2026-11-27T10:00:00.000Z',
    ...over,
  });

  it('stores the folder sealed and opens it on read', () => {
    const s = session();
    repo.insert(s);
    expect(cellType(tmp.db, 'agent_sessions', 'folder', s.id)).toBe('blob');
    const raw = (tmp.db.prepare('SELECT folder FROM agent_sessions WHERE id = ?').get(s.id) as { folder: Buffer }).folder;
    expect(raw.toString('latin1')).not.toContain('shop');
    expect(repo.findById(s.id)).toMatchObject({ id: s.id, folder: '/Users/ann/Projects/shop', endedAt: null, endReason: null });
  });

  it('stores no folder as null', () => {
    const s = session({ folder: null });
    repo.insert(s);
    expect(cellType(tmp.db, 'agent_sessions', 'folder', s.id)).toBe('null');
    expect(repo.findById(s.id)?.folder).toBeNull();
    expect(repo.findById('nope')).toBeNull();
  });

  it('refuses a plaintext folder planted in the sealed column', () => {
    const s = session();
    repo.insert(s);
    tmp.db.prepare("UPDATE agent_sessions SET folder = '/planted' WHERE id = ?").run(s.id);
    expect(() => repo.findById(s.id)).toThrow();
  });

  it('throws when the row cannot be written, so the caller can refuse the session', () => {
    const s = session();
    repo.insert(s);
    expect(() => repo.insert(s)).toThrow(/UNIQUE/);
  });

  it('writes client info once', () => {
    const s = session();
    repo.insert(s);
    expect(repo.setClientInfoOnce(s.id, 'claude-code', '2.1')).toBe(true);
    expect(repo.setClientInfoOnce(s.id, 'other', '9')).toBe(false);
    expect(repo.findById(s.id)).toMatchObject({ clientName: 'claude-code', clientVersion: '2.1' });
    const named = session({ clientName: 'cursor', clientVersion: null });
    repo.insert(named);
    expect(repo.setClientInfoOnce(named.id, 'other', '9')).toBe(false);
    const versioned = session({ clientName: null, clientVersion: '1' });
    repo.insert(versioned);
    expect(repo.setClientInfoOnce(versioned.id, 'other', '9')).toBe(false);
  });

  it('closes once: the first reason stays', () => {
    const s = session();
    repo.insert(s);
    expect(repo.close(s.id, '2026-11-27T11:00:00.000Z', 'user-ended')).toBe(true);
    expect(repo.close(s.id, '2026-11-27T12:00:00.000Z', 'client-closed')).toBe(false);
    expect(repo.findById(s.id)).toMatchObject({ endedAt: '2026-11-27T11:00:00.000Z', endReason: 'user-ended' });
  });

  it('closes every row a crash left open as unknown, and leaves closed ones alone', () => {
    const open1 = session();
    const open2 = session();
    const done = session();
    for (const s of [open1, open2, done]) repo.insert(s);
    repo.close(done.id, '2026-11-27T11:00:00.000Z', 'app-quit');
    expect(repo.closeOrphans('2026-11-28T08:00:00.000Z')).toBe(2);
    expect(repo.findById(open1.id)).toMatchObject({ endedAt: '2026-11-28T08:00:00.000Z', endReason: 'unknown' });
    expect(repo.findById(done.id)).toMatchObject({ endedAt: '2026-11-27T11:00:00.000Z', endReason: 'app-quit' });
  });

  it('prunes sessions that ended over 90 days ago; a live session is never pruned', () => {
    const day = 86_400_000;
    const iso = (ms: number) => new Date(ms).toISOString();
    const old = session({ startedAt: iso(Date.now() - 200 * day) });
    const recent = session({ startedAt: iso(Date.now() - 200 * day) });
    const live = session({ startedAt: iso(Date.now() - 200 * day) });
    for (const s of [old, recent, live]) repo.insert(s);
    repo.close(old.id, iso(Date.now() - 91 * day), 'client-closed');
    repo.close(recent.id, iso(Date.now() - 89 * day), 'client-closed');
    expect(repo.deleteEndedOlderThan(90)).toBe(1);
    expect(repo.findById(old.id)).toBeNull();
    expect(repo.findById(recent.id)).not.toBeNull();
    expect(repo.findById(live.id)).not.toBeNull();
  });

  it('counts calls, refusals and failures per session; the asking round counts as none of them', () => {
    const s = session();
    repo.insert(s);
    for (const [outcome, ts] of [
      ['ok', '2026-11-27T10:00:01.000Z'],
      ['INPUT_REQUIRED', '2026-11-27T10:00:07.000Z'],
      ['NOT_OPEN', '2026-11-27T10:00:02.000Z'],
      ['TIMEOUT', '2026-11-27T10:00:04.000Z'],
      ['DB_ERROR', '2026-11-27T10:00:05.000Z'],
      ['ok', '2026-11-27T10:00:03.000Z'],
    ] as const) {
      logRepo.insert(entry({ sessionId: s.id, outcome, ts }));
    }
    logRepo.insert(entry({ sessionId: 'another', outcome: 'ok' }));
    const counts = { callCount: 5, refusedCount: 1, failedCount: 2, lastCallAt: '2026-11-27T10:00:05.000Z' };
    expect(repo.findById(s.id)).toMatchObject(counts);
    expect(repo.list({ includeEnded: true, limit: 10 })[0]).toMatchObject({ callCount: 5, refusedCount: 1, failedCount: 2 });
  });

  it('a session with no calls has zero counts and no last call', () => {
    const s = session();
    repo.insert(s);
    expect(repo.findById(s.id)).toMatchObject({ callCount: 0, refusedCount: 0, failedCount: 0, lastCallAt: null });
  });

  it('lists live sessions only unless ended ones are asked for, and filters by token', () => {
    const live = session({ tokenId: 't1' });
    const ended = session({ tokenId: 't1' });
    const otherToken = session({ tokenId: 't2' });
    for (const s of [live, ended, otherToken]) repo.insert(s);
    repo.close(ended.id, '2026-11-27T11:00:00.000Z', 'client-closed');
    const ids = (q: AgentSessionsQuery) => repo.list(q).map((r) => r.id).sort((a, b) => a.localeCompare(b));
    expect(ids({ includeEnded: false, limit: 10 })).toEqual([live.id, otherToken.id].sort((a, b) => a.localeCompare(b)));
    expect(ids({ includeEnded: true, tokenId: 't1', limit: 10 })).toEqual([live.id, ended.id].sort((a, b) => a.localeCompare(b)));
  });

  it('pages past 200 sessions of one token on (started_at, id), sessions sharing a start included', () => {
    for (let i = 0; i < 230; i++) {
      // Ten sessions per start time.
      repo.insert(session({ startedAt: new Date(Date.UTC(2026, 10, 27, 10, 0, Math.floor(i / 10))).toISOString() }));
    }
    const seen: string[] = [];
    let before: AgentSessionsQuery['before'];
    for (;;) {
      const page = repo.list({ tokenId: 't1', includeEnded: true, limit: 200, ...(before ? { before } : {}) });
      seen.push(...page.map((r) => r.id));
      if (page.length < 200) break;
      const last = page.at(-1)!;
      before = { key: last.startedAt, id: last.id };
    }
    const expected = tmp.db.prepare('SELECT id FROM agent_sessions ORDER BY started_at DESC, id DESC').all() as { id: string }[];
    expect(seen).toEqual(expected.map((r) => r.id));
    expect(new Set(seen).size).toBe(230);
  });

  it('reads a listed folder that cannot be opened as none, and keeps the row', () => {
    const a = session();
    const b = session({ startedAt: '2026-11-27T09:00:00.000Z' });
    repo.insert(a);
    repo.insert(b);
    const cellA = (tmp.db.prepare('SELECT folder FROM agent_sessions WHERE id = ?').get(a.id) as { folder: Buffer }).folder;
    tmp.db.prepare('UPDATE agent_sessions SET folder = ? WHERE id = ?').run(cellA, b.id);
    expect(repo.list({ includeEnded: true, limit: 10 }).map((r) => [r.id, r.folder])).toEqual([
      [a.id, '/Users/ann/Projects/shop'],
      [b.id, null],
    ]);
  });
});

describe('Session counters (X27 §17.6)', () => {
  let tmp: TempDb;
  let sessions: AgentSessionRepo;
  let log: AgentReadLogRepo;

  beforeEach(() => {
    tmp = createTempDb();
    sessions = new AgentSessionRepo(tmp.db, createTempCipher());
    log = new AgentReadLogRepo(tmp.db, createTempCipher());
  });
  afterEach(() => tmp.cleanup());

  const open = (id = randomUUID(), startedAt = '2026-11-27T10:00:00.000Z') => {
    sessions.insert({ id, tokenId: 't1', tokenName: 'Claude', clientName: null, clientVersion: null, folder: null, startedAt });
    return id;
  };
  const counts = (id: string) => {
    const { callCount, refusedCount, failedCount, lastCallAt } = sessions.findById(id)!;
    return { callCount, refusedCount, failedCount, lastCallAt };
  };

  it('moves each counter by one call in the same transaction as the row, by the refused and failed lists', () => {
    const id = open();
    log.insert(entry({ sessionId: id, ts: '2026-11-27T10:00:01.000Z', outcome: 'ok' }));
    expect(counts(id)).toEqual({ callCount: 1, refusedCount: 0, failedCount: 0, lastCallAt: '2026-11-27T10:00:01.000Z' });
    log.insert(entry({ sessionId: id, ts: '2026-11-27T10:00:02.000Z', outcome: 'NOT_SHARED' }));
    expect(counts(id)).toEqual({ callCount: 2, refusedCount: 1, failedCount: 0, lastCallAt: '2026-11-27T10:00:02.000Z' });
    log.insert(entry({ sessionId: id, ts: '2026-11-27T10:00:03.000Z', outcome: 'UNREACHABLE' }));
    expect(counts(id)).toEqual({ callCount: 3, refusedCount: 1, failedCount: 1, lastCallAt: '2026-11-27T10:00:03.000Z' });
  });

  it('counts a paused call once: the asking round moves nothing, not even the last call time', () => {
    const id = open();
    log.insert(entry({ sessionId: id, ts: '2026-11-27T10:00:01.000Z', outcome: 'ok' }));
    log.insert(entry({ sessionId: id, ts: '2026-11-27T10:00:09.000Z', outcome: 'INPUT_REQUIRED' }));
    expect(counts(id)).toEqual({ callCount: 1, refusedCount: 0, failedCount: 0, lastCallAt: '2026-11-27T10:00:01.000Z' });
    expect(log.count()).toBe(2);
  });

  it('keeps the newest call time whatever order rows arrive in, as the backfill’s MAX does', () => {
    const id = open();
    log.insert(entry({ sessionId: id, ts: '2026-11-27T10:00:05.000Z' }));
    log.insert(entry({ sessionId: id, ts: '2026-11-27T10:00:03.000Z' }));
    expect(counts(id).lastCallAt).toBe('2026-11-27T10:00:05.000Z');
  });

  it('moves no session for a row outside a session or for a session with no row, and still writes the row', () => {
    const id = open();
    log.insert(entry({ sessionId: null }));
    log.insert(entry({ sessionId: 'ghost' }));
    expect(log.count()).toBe(2);
    expect(counts(id)).toEqual({ callCount: 0, refusedCount: 0, failedCount: 0, lastCallAt: null });
  });

  it('writes no row when the counter update throws', () => {
    const id = open();
    // The log stays; the sessions table the update needs goes.
    tmp.db.exec('DROP TABLE agent_sessions');
    expect(() => log.insert(entry({ sessionId: id }))).toThrow(/agent_sessions/);
    expect(log.count()).toBe(0);
  });

  it('writes no row when the counter update throws inside the runner’s own transaction either, and rolls back only the row', () => {
    const id = open();
    log.insert(entry({ sessionId: id, ts: '2026-11-27T10:00:01.000Z' }));
    tmp.db.exec(`CREATE TRIGGER block_counters BEFORE UPDATE OF call_count ON agent_sessions BEGIN SELECT RAISE(ABORT, 'blocked'); END`);
    expect(() => log.transaction(() => log.insert(entry({ sessionId: id, ts: '2026-11-27T10:00:02.000Z' })))).toThrow(/blocked/);
    expect(log.count()).toBe(1);
    expect(counts(id).callCount).toBe(1);
  });

  it('is not lowered by pruning the log: the counters are lifetime totals', () => {
    const id = open();
    const day = 86_400_000;
    log.insert(entry({ sessionId: id, ts: new Date(Date.now() - 100 * day).toISOString(), outcome: 'TIMEOUT' }));
    log.insert(entry({ sessionId: id, ts: new Date(Date.now() - 95 * day).toISOString(), outcome: 'NOT_OPEN' }));
    const recent = new Date(Date.now() - day).toISOString();
    log.insert(entry({ sessionId: id, ts: recent, outcome: 'ok' }));
    expect(log.deleteOlderThan(90)).toBe(2);
    expect(log.count()).toBe(1);
    expect(counts(id)).toEqual({ callCount: 3, refusedCount: 1, failedCount: 1, lastCallAt: recent });
  });

  it('matches the log after a mixed run: every counter is what the rows say', () => {
    const id = open();
    const outcomes = ['ok', 'ok', 'INPUT_REQUIRED', 'NAMESPACE_DENIED', 'DB_ERROR', 'BUSY', 'ok', 'INPUT_REQUIRED', 'PROPOSAL_LIMIT'] as const;
    outcomes.forEach((outcome, i) => log.insert(entry({ sessionId: id, outcome, ts: `2026-11-27T10:00:${String(i).padStart(2, '0')}.000Z` })));
    const fromRows = tmp.db
      .prepare(
        `SELECT COUNT(*) AS calls FROM agent_read_log WHERE session_id = ? AND outcome <> 'INPUT_REQUIRED'`,
      )
      .get(id) as { calls: number };
    expect(counts(id)).toEqual({ callCount: fromRows.calls, refusedCount: 2, failedCount: 2, lastCallAt: '2026-11-27T10:00:08.000Z' });
  });
});

describe('AgentReadLogRepo.listCalls fields (X27 §17.7)', () => {
  let tmp: TempDb;

  beforeEach(() => {
    tmp = createTempDb();
  });
  afterEach(() => tmp.cleanup());

  it('summary rows are the full rows without the request and the error text, and opens no sealed cell', () => {
    const cipher = createTempCipher();
    const repo = new AgentReadLogRepo(tmp.db, cipher);
    repo.insert(entry({ ts: '2026-11-27T10:00:01.000Z', outcome: 'ok', sessionId: 's1', connectionId: 'c1', connectionName: 'prod' }));
    repo.insert(
      entry({ ts: '2026-11-27T10:00:02.000Z', outcome: 'DB_ERROR', serverCode: 2, codeName: 'BadValue', errorMessage: 'DB_ERROR: bad field ssn', sessionId: 's1' }),
    );
    repo.insert(entry({ ts: '2026-11-27T10:00:03.000Z', outcome: 'NOT_OPEN', requestJson: null }));

    const full = repo.listCalls({ outcome: 'all', limit: 10 });
    expect(full.map((r) => r.request !== null || r.errorMessage !== null)).toEqual([false, true, true]);

    const open = vi.spyOn(cipher, 'open');
    const summary = repo.listCalls({ outcome: 'all', limit: 10, fields: 'summary' });
    expect(open).not.toHaveBeenCalled();
    expect(summary).toEqual(full.map((r) => ({ ...r, request: null, errorMessage: null, requestTruncated: false })));
    // The code fields are plaintext columns and stay.
    expect(summary.find((r) => r.outcome === 'DB_ERROR')).toMatchObject({ serverCode: 2, codeName: 'BadValue', errorMessage: null });

    // A full read does open them, and the explicit default is the same as none.
    expect(repo.listCalls({ outcome: 'all', limit: 10, fields: 'full' })).toEqual(full);
    expect(open).toHaveBeenCalled();
  });

  it('keeps filters, order and the cursor when summary is asked for', () => {
    const repo = new AgentReadLogRepo(tmp.db, createTempCipher());
    for (let i = 0; i < 5; i++) repo.insert(entry({ ts: '2026-11-27T10:00:00.000Z', tool: i % 2 ? 'count' : 'find' }));
    const first = repo.listCalls({ outcome: 'all', limit: 2, fields: 'summary' });
    const next = repo.listCalls({ outcome: 'all', limit: 5, fields: 'summary', before: { ts: first[1]!.ts, id: first[1]!.id } });
    expect([...first, ...next].map((r) => r.id)).toEqual(repo.listCalls({ outcome: 'all', limit: 5 }).map((r) => r.id));
    expect(repo.listCalls({ outcome: 'all', limit: 5, fields: 'summary', tool: 'count' })).toHaveLength(2);
  });

  it('reads a row that cannot be opened as none in a full read and never touches it in a summary read', () => {
    const repo = new AgentReadLogRepo(tmp.db, createTempCipher());
    const id = repo.insert(entry());
    tmp.db.prepare('UPDATE agent_read_log SET request_json = ? WHERE id = ?').run(Buffer.from('not a sealed cell'), id);
    expect(repo.listCalls({ outcome: 'all', limit: 5, fields: 'summary' })).toEqual([expect.objectContaining({ id, request: null })]);
  });
});

describe('AgentSessionRepo at scale (X27 §17.7)', () => {
  let tmp: TempDb;
  let sessions: AgentSessionRepo;
  let log: AgentReadLogRepo;

  interface Seeded {
    id: string;
    tokenId: string;
    startedAt: string;
    ended: boolean;
    callCount: number;
    refusedCount: number;
    failedCount: number;
    lastCallAt: string | null;
  }
  let seeded: Seeded[];

  beforeEach(() => {
    tmp = createTempDb();
    sessions = new AgentSessionRepo(tmp.db, createTempCipher());
    log = new AgentReadLogRepo(tmp.db, createTempCipher());
    seeded = [];
    // 500 sessions of two Agents. Twenty share each of 25 start times; call counts run 3 to 21 in steps of 3, so counts and last calls tie across sessions.
    for (let i = 0; i < 500; i++) {
      const id = randomUUID();
      const startedAt = new Date(Date.UTC(2026, 10, 1, 10, 0, i % 25)).toISOString();
      const tokenId = i % 2 === 0 ? 't1' : 't2';
      const live = i < 5;
      // Three of every five sessions have no call, live ones included (i = 0, 1 and 2 are live and empty).
      const empty = i % 5 < 3;
      sessions.insert({ id, tokenId, tokenName: tokenId, clientName: null, clientVersion: null, folder: null, startedAt });
      const row: Seeded = { id, tokenId, startedAt, ended: !live, callCount: 0, refusedCount: 0, failedCount: 0, lastCallAt: null };
      if (!empty) {
        const n = 3 + 3 * (i % 7);
        for (let j = 0; j < n; j++) {
          const outcome = i % 4 === 0 && j === 0 ? 'NOT_OPEN' : i % 6 === 0 && j === n - 1 ? 'TIMEOUT' : 'ok';
          const ts = new Date(Date.parse(startedAt) + (j + 1) * 1000).toISOString();
          log.insert(entry({ sessionId: id, ts, outcome, requestJson: null }));
          row.callCount += 1;
          if (outcome === 'NOT_OPEN') row.refusedCount += 1;
          if (outcome === 'TIMEOUT') row.failedCount += 1;
          row.lastCallAt = ts;
        }
        // A paused call's asking round, which counts for nothing.
        if (i % 10 === 0) log.insert(entry({ sessionId: id, ts: new Date(Date.parse(startedAt) + 60_000).toISOString(), outcome: 'INPUT_REQUIRED', requestJson: null }));
      }
      if (!live) sessions.close(id, new Date(Date.parse(startedAt) + 120_000).toISOString(), 'client-closed');
      seeded.push(row);
    }
  });
  afterEach(() => tmp.cleanup());

  const key = (r: Seeded, sort: NonNullable<AgentSessionsQuery['sort']>): string | number =>
    sort === 'started' ? r.startedAt : sort === 'lastCall' ? (r.lastCallAt ?? r.startedAt) : r.callCount;
  /** The expected order: the sort descending, the id descending. */
  const inMemory = (rows: Seeded[], sort: NonNullable<AgentSessionsQuery['sort']>): string[] =>
    [...rows]
      .sort((a, b) => {
        const ka = key(a, sort);
        const kb = key(b, sort);
        if (ka !== kb) return ka < kb ? 1 : -1;
        return a.id < b.id ? 1 : -1;
      })
      .map((r) => r.id);

  const pageAll = (query: Omit<AgentSessionsQuery, 'limit' | 'before'>, limit = 37): string[] => {
    const seen: string[] = [];
    let before: AgentSessionsQuery['before'];
    for (;;) {
      const page = sessions.list({ ...query, limit, ...(before ? { before } : {}) });
      seen.push(...page.map((r) => r.id));
      const last = page.at(-1);
      if (!last || page.length < limit) return seen;
      before = { key: sessionSortKey(last, query.sort), id: last.id };
    }
  };

  const SORTS = ['started', 'lastCall', 'calls'] as const;

  it('holds the counters of every session exactly as the rows were written', () => {
    for (const s of seeded) {
      expect(sessions.findById(s.id)).toMatchObject({ callCount: s.callCount, refusedCount: s.refusedCount, failedCount: s.failedCount, lastCallAt: s.lastCallAt });
    }
    expect(log.count()).toBeGreaterThan(2000);
  });

  it.each(SORTS)('pages every session by %s at 37 to the end: no gap, no repeat, the order of an in-memory sort', (sort) => {
    const seen = pageAll({ includeEnded: true, sort });
    expect(seen).toHaveLength(500);
    expect(new Set(seen).size).toBe(500);
    expect(seen).toEqual(inMemory(seeded, sort));
  });

  it.each(SORTS)('pages one Agent’s sessions by %s to the end', (sort) => {
    const seen = pageAll({ tokenId: 't2', includeEnded: true, sort });
    expect(seen).toEqual(inMemory(seeded.filter((s) => s.tokenId === 't2'), sort));
  });

  it.each(SORTS)('hides ended sessions with no call when asked, by %s, and always shows the live ones', (sort) => {
    const seen = pageAll({ includeEnded: true, sort, hideEmpty: true });
    const shown = seeded.filter((s) => !s.ended || s.callCount > 0);
    expect(seen).toEqual(inMemory(shown, sort));
    // Three live sessions have no call, and still show.
    expect(seeded.filter((s) => !s.ended && s.callCount === 0)).toHaveLength(3);
    for (const live of seeded.filter((s) => !s.ended)) expect(seen).toContain(live.id);
    expect(seen.length).toBe(500 - seeded.filter((s) => s.ended && s.callCount === 0).length);
  });

  it.each(SORTS)('keeps only sessions with a refusal or a failure when asked, by %s', (sort) => {
    const seen = pageAll({ includeEnded: true, sort, hasProblems: true });
    const problems = seeded.filter((s) => s.refusedCount + s.failedCount > 0);
    expect(problems.length).toBeGreaterThan(40);
    expect(seen).toEqual(inMemory(problems, sort));
  });

  it('combines the filters with the token and the live-only switch', () => {
    const seen = pageAll({ tokenId: 't1', includeEnded: false, sort: 'calls', hideEmpty: true, hasProblems: true });
    expect(seen).toEqual(inMemory(seeded.filter((s) => s.tokenId === 't1' && !s.ended && s.refusedCount + s.failedCount > 0), 'calls'));
  });

  it('gives each sort its own order on one repository, with no cursor: a cached statement is never shared across sorts', () => {
    const byStart = sessions.list({ includeEnded: true, sort: 'started', limit: 10 }).map((r) => r.id);
    const byCalls = sessions.list({ includeEnded: true, sort: 'calls', limit: 10 }).map((r) => r.id);
    const byLast = sessions.list({ includeEnded: true, sort: 'lastCall', limit: 10 }).map((r) => r.id);
    const byDefault = sessions.list({ includeEnded: true, limit: 10 }).map((r) => r.id);
    expect(byStart).toEqual(inMemory(seeded, 'started').slice(0, 10));
    expect(byCalls).toEqual(inMemory(seeded, 'calls').slice(0, 10));
    expect(byLast).toEqual(inMemory(seeded, 'lastCall').slice(0, 10));
    expect(byDefault).toEqual(byStart);
    expect(new Set([byStart.join(), byCalls.join(), byLast.join()]).size).toBe(3);
  });

  it('reads the stored counters: nothing counts the log per row any more', () => {
    // A counter edited in place is what the list returns; a count over the log would hide the edit.
    const target = seeded[100]!;
    tmp.db.prepare('UPDATE agent_sessions SET call_count = 999 WHERE id = ?').run(target.id);
    expect(sessions.list({ includeEnded: true, sort: 'calls', limit: 1 })[0]).toMatchObject({ id: target.id, callCount: 999 });
    expect(sessions.findById(target.id)!.callCount).toBe(999);
  });

  it('stays correct after the log is pruned and after sessions are cleared', () => {
    tmp.db.prepare("UPDATE agent_read_log SET ts = '2025-01-01T00:00:00.000Z'").run();
    expect(log.deleteOlderThan(90)).toBeGreaterThan(1000);
    expect(log.count()).toBe(0);
    expect(pageAll({ includeEnded: true, sort: 'calls' })).toEqual(inMemory(seeded, 'calls'));
    const ids = sessions.clearableIds({ scope: 'empty' });
    expect(ids).toHaveLength(seeded.filter((s) => s.ended && s.callCount === 0).length);
    expect(sessions.deleteSessionsAndCalls(ids)).toEqual({ sessions: ids.length, calls: 0 });
    expect(pageAll({ includeEnded: true, sort: 'calls' })).toEqual(inMemory(seeded.filter((s) => !ids.includes(s.id)), 'calls'));
  });
});

describe('AgentReadLogRepo.sessionReach (X27 §17.7)', () => {
  let tmp: TempDb;
  let repo: AgentReadLogRepo;

  beforeEach(() => {
    tmp = createTempDb();
    repo = new AgentReadLogRepo(tmp.db, createTempCipher());
  });
  afterEach(() => tmp.cleanup());

  const at = (sec: number) => `2026-11-27T10:00:${String(sec).padStart(2, '0')}.000Z`;

  it('groups one session by Connection, newest first, with counts, the newest name and the newest problem', () => {
    const row = (connectionId: string | null, connectionName: string | null, outcome: AgentReadLogEntry['outcome'], sec: number, sessionId = 's1') =>
      repo.insert(entry({ sessionId, connectionId, connectionName, outcome, ts: at(sec), requestJson: null }));
    // c1: renamed once; two ok, a refusal, then a failure, then an ok. The asking round is no call.
    row('c1', 'Orders', 'ok', 1);
    row('c1', 'Orders', 'NOT_OPEN', 2);
    row('c1', 'Orders', 'INPUT_REQUIRED', 3);
    row('c1', 'Orders v2', 'TIMEOUT', 4);
    row('c1', 'Orders v2', 'ok', 5);
    // c2: only ok; its last problem is none.
    row('c2', 'Billing', 'ok', 8);
    row('c2', 'Billing', 'ok', 9);
    // c3: a refusal after a failure; the newest problem is the refusal.
    row('c3', 'Audit', 'DB_ERROR', 6);
    row('c3', 'Audit', 'NAMESPACE_DENIED', 7);
    // No Connection, another session, and a row outside a session are left out.
    row(null, null, 'ok', 20);
    row('c1', 'Orders', 'ok', 21, 's2');
    row('c1', 'Orders', 'ok', 22, null as unknown as string);

    expect(repo.sessionReach('s1')).toEqual([
      { connectionId: 'c2', connectionName: 'Billing', calls: 2, refused: 0, failed: 0, lastAt: at(9), lastProblem: null },
      { connectionId: 'c3', connectionName: 'Audit', calls: 2, refused: 1, failed: 1, lastAt: at(7), lastProblem: 'NAMESPACE_DENIED' },
      { connectionId: 'c1', connectionName: 'Orders v2', calls: 4, refused: 1, failed: 1, lastAt: at(5), lastProblem: 'TIMEOUT' },
    ]);
  });

  it('takes the newest call time without the asking rounds, as calls and the session’s last call do', () => {
    const row = (connectionId: string, outcome: AgentReadLogEntry['outcome'], sec: number) =>
      repo.insert(entry({ sessionId: 's1', connectionId, connectionName: connectionId, outcome, ts: at(sec), requestJson: null }));
    row('c1', 'ok', 1);
    row('c1', 'INPUT_REQUIRED', 9);
    // A Connection only ever asked for has no call; its asking round's time stands in, and it is still listed.
    row('c2', 'INPUT_REQUIRED', 5);
    const reach = repo.sessionReach('s1');
    expect(reach.map((r) => [r.connectionId, r.calls, r.lastAt])).toEqual([
      ['c2', 0, at(5)],
      ['c1', 1, at(1)],
    ]);
  });

  it('is empty for a session that named no Connection and for one that does not exist', () => {
    repo.insert(entry({ sessionId: 's1', connectionId: null }));
    expect(repo.sessionReach('s1')).toEqual([]);
    expect(repo.sessionReach('nobody')).toEqual([]);
  });

  it('reads a Connection whose rows all lack a name as null, and breaks a tie on time by the row id', () => {
    repo.insert(entry({ sessionId: 's1', connectionId: 'c1', connectionName: null, ts: at(1) }));
    repo.insert(entry({ sessionId: 's1', connectionId: 'c1', connectionName: 'Named', ts: at(1) }));
    const [reach] = repo.sessionReach('s1');
    expect(reach).toMatchObject({ connectionId: 'c1', calls: 2 });
    // Two rows with the same time: whichever has the greater id is the newest row, and its name is the answer.
    const newest = tmp.db.prepare("SELECT connection_name AS n FROM agent_read_log WHERE session_id = 's1' ORDER BY ts DESC, id DESC LIMIT 1").get() as { n: string | null };
    expect(reach!.connectionName).toBe(newest.n);
  });

  it('uses the session index in one grouped read', () => {
    for (let i = 0; i < 30; i++) repo.insert(entry({ sessionId: `s${i % 3}`, connectionId: `c${i % 5}`, ts: at(i), requestJson: null }));
    const plan = (
      tmp.db
        .prepare(
          `EXPLAIN QUERY PLAN SELECT connection_id, COUNT(*) FROM agent_read_log WHERE session_id = 's1' AND connection_id IS NOT NULL GROUP BY connection_id`,
        )
        .all() as Array<{ detail: string }>
    )
      .map((r) => r.detail)
      .join('\n');
    expect(plan).toContain('idx_agent_read_log_session');
  });
});

describe('AgentSessionRepo neighbours, token counts and clearing (X27 §17.7)', () => {
  let tmp: TempDb;
  let repo: AgentSessionRepo;
  let log: AgentReadLogRepo;

  beforeEach(() => {
    tmp = createTempDb();
    repo = new AgentSessionRepo(tmp.db, createTempCipher());
    log = new AgentReadLogRepo(tmp.db, createTempCipher());
  });
  afterEach(() => tmp.cleanup());

  const at = (sec: number) => `2026-11-27T10:00:${String(sec).padStart(2, '0')}.000Z`;
  function make(id: string, sec: number, over: { token?: string; calls?: number; ended?: boolean } = {}) {
    repo.insert({ id, tokenId: over.token ?? 't1', tokenName: 'A', clientName: null, clientVersion: null, folder: null, startedAt: at(sec) });
    for (let i = 0; i < (over.calls ?? 1); i++) log.insert(entry({ sessionId: id, ts: at(sec + 1), requestJson: null }));
    if (over.ended !== false) repo.close(id, at(sec + 30), 'client-closed');
  }

  describe('neighbour', () => {
    it('steps to the previous and next session by start, skipping ended sessions with no call, and stays on one Agent', () => {
      make('a', 1);
      make('b', 2, { calls: 0 });
      make('c', 3, { calls: 0 });
      make('d', 4);
      make('other', 5, { token: 't2' });
      make('e', 6, { calls: 0, ended: false });
      expect(repo.neighbour('older', 't1', { startedAt: at(4), id: 'd' })).toMatchObject({ id: 'a' });
      expect(repo.neighbour('newer', 't1', { startedAt: at(1), id: 'a' })).toMatchObject({ id: 'd' });
      // A live session with no call is not skipped.
      expect(repo.neighbour('newer', 't1', { startedAt: at(4), id: 'd' })).toMatchObject({ id: 'e', endedAt: null });
      expect(repo.neighbour('older', 't1', { startedAt: at(1), id: 'a' })).toBeNull();
      expect(repo.neighbour('newer', 't1', { startedAt: at(6), id: 'e' })).toBeNull();
    });

    it('orders sessions that share a start by id, so a tie has one neighbour each way', () => {
      make('a', 1);
      make('b', 1);
      make('c', 1);
      expect(repo.neighbour('older', 't1', { startedAt: at(1), id: 'c' })).toMatchObject({ id: 'b' });
      expect(repo.neighbour('older', 't1', { startedAt: at(1), id: 'b' })).toMatchObject({ id: 'a' });
      expect(repo.neighbour('newer', 't1', { startedAt: at(1), id: 'a' })).toMatchObject({ id: 'b' });
      expect(repo.neighbour('newer', 't1', { startedAt: at(1), id: 'c' })).toBeNull();
    });

    it('uses the token index for both directions', () => {
      for (let i = 0; i < 20; i++) make(`s${i}`, i);
      const plan = (
        tmp.db
          .prepare(
            `EXPLAIN QUERY PLAN SELECT id FROM agent_sessions WHERE token_id = 't1' AND (started_at < '${at(9)}' OR (started_at = '${at(9)}' AND id < 's9')) ORDER BY started_at DESC, id DESC LIMIT 1`,
          )
          .all() as Array<{ detail: string }>
      )
        .map((r) => r.detail)
        .join('\n');
      expect(plan).toContain('idx_agent_sessions_token');
      expect(plan).not.toContain('TEMP B-TREE');
    });
  });

  describe('countsByToken', () => {
    it('counts each Agent’s sessions and its ended ones with no call, and open rows only when they are live', () => {
      make('a', 1);
      make('b', 2, { calls: 0 });
      make('c', 3, { calls: 0, ended: false });
      make('d', 4, { token: 't2', calls: 0 });
      make('held', 5, { calls: 2, ended: false });
      tmp.db.prepare("INSERT INTO agent_sessions (id, started_at) VALUES ('x', ?)").run(at(9));
      expect(Object.fromEntries(repo.countsByToken(['c', 'held']))).toEqual({
        t1: { sessionCount: 4, emptySessionCount: 1 },
        t2: { sessionCount: 1, emptySessionCount: 1 },
      });
      // An open row the app does not hold is in no list, so in no count.
      expect(Object.fromEntries(repo.countsByToken([]))).toEqual({
        t1: { sessionCount: 2, emptySessionCount: 1 },
        t2: { sessionCount: 1, emptySessionCount: 1 },
      });
    });

    it('is empty with no session', () => {
      expect(repo.countsByToken([]).size).toBe(0);
    });
  });

  describe('clearing', () => {
    const backs = (proposalStatus: string, sessionId: string | null, proposalId = randomUUID()) => {
      tmp.db
        .prepare(
          `INSERT INTO agent_proposals (id, kind, status, connection_id, connection_name, source_db, source_collection, source_field,
             target_db, target_collection, target_field, pair_key, created_at, expires_at)
           VALUES (?, 'reference_rule', ?, 'c1', 'Orders', 'a', 'b', 'c', 'a', 'd', 'e', ?, ?, ?)`,
        )
        .run(proposalId, proposalStatus, proposalId, at(1), at(59));
      tmp.db
        .prepare(`INSERT INTO agent_proposal_backers (id, proposal_id, token_id, session_id, reason, created_at) VALUES (?, ?, 't1', ?, x'00', ?)`)
        .run(randomUUID(), proposalId, sessionId, at(1));
    };

    function world() {
      make('empty-1', 1, { calls: 0 });
      make('empty-2', 2, { calls: 0 });
      make('had-calls', 3, { calls: 2 });
      make('live-empty', 4, { calls: 0, ended: false });
      make('live-calls', 5, { calls: 3, ended: false });
      make('other-token', 6, { token: 't2', calls: 0 });
      log.insert(entry({ sessionId: null, requestJson: null }));
    }

    it('chooses only ended sessions, by scope and token, newest first', () => {
      world();
      expect(repo.clearableIds({ scope: 'empty' })).toEqual(['other-token', 'empty-2', 'empty-1']);
      expect(repo.clearableIds({ scope: 'ended' })).toEqual(['other-token', 'had-calls', 'empty-2', 'empty-1']);
      expect(repo.clearableIds({ scope: 'ended', tokenId: 't1' })).toEqual(['had-calls', 'empty-2', 'empty-1']);
      expect(repo.clearableIds({ scope: 'empty', tokenId: 't2' })).toEqual(['other-token']);
    });

    it('keeps a session that backs a pending or later Proposal, and frees one whose Proposal is decided', () => {
      world();
      backs('pending', 'empty-1');
      backs('later', 'had-calls');
      backs('declined', 'empty-2');
      backs('pending', null);
      expect(repo.clearableIds({ scope: 'ended' })).toEqual(['other-token', 'empty-2']);
    });

    it('olderThan matches by the end time against one cutoff', () => {
      make('old', 1);
      repo.close('old', at(1), 'client-closed');
      tmp.db.prepare("UPDATE agent_sessions SET ended_at = '2026-01-01T00:00:00.000Z' WHERE id = 'old'").run();
      make('recent', 2);
      expect(repo.clearableIds({ scope: 'olderThan', cutoff: '2026-06-01T00:00:00.000Z' })).toEqual(['old']);
      expect(repo.clearableIds({ scope: 'olderThan', cutoff: '2026-12-01T00:00:00.000Z' })).toEqual(['recent', 'old']);
      expect(() => repo.clearableIds({ scope: 'olderThan' })).toThrow(/cutoff/);
    });

    it('counts the log rows these sessions own', () => {
      world();
      expect(repo.countLogRows(['had-calls', 'empty-1'])).toBe(2);
      expect(repo.countLogRows([])).toBe(0);
      expect(repo.countLogRows(['live-calls'])).toBe(3);
    });

    it('deletes the sessions and their rows in one transaction, and leaves live sessions, other rows and rows with no session', () => {
      world();
      const ids = repo.clearableIds({ scope: 'ended' });
      expect(repo.deleteSessionsAndCalls(ids)).toEqual({ sessions: 4, calls: 2 });
      expect(repo.findById('had-calls')).toBeNull();
      expect(repo.findById('live-calls')).not.toBeNull();
      expect(repo.findById('live-empty')).not.toBeNull();
      const left = log.listCalls({ outcome: 'all', limit: 50 }).map((r) => r.sessionId);
      expect(left.filter((id) => id === 'live-calls')).toHaveLength(3);
      expect(left.filter((id) => id === null)).toHaveLength(1);
      expect(left).toHaveLength(4);
    });

    it('checks each id again at delete time: one that began backing a Proposal, or is not ended, stays', () => {
      world();
      const ids = repo.clearableIds({ scope: 'ended' });
      backs('pending', 'had-calls');
      tmp.db.prepare("UPDATE agent_sessions SET ended_at = NULL WHERE id = 'empty-1'").run();
      expect(repo.deleteSessionsAndCalls([...ids, 'live-calls'])).toEqual({ sessions: 2, calls: 0 });
      expect(repo.findById('had-calls')).not.toBeNull();
      expect(repo.findById('empty-1')).not.toBeNull();
      expect(repo.findById('live-calls')).not.toBeNull();
      expect(log.count()).toBe(2 + 3 + 1);
    });

    it('rolls back both deletes when the second fails', () => {
      world();
      tmp.db.exec(`CREATE TRIGGER keep_sessions BEFORE DELETE ON agent_sessions BEGIN SELECT RAISE(ABORT, 'blocked'); END`);
      expect(() => repo.deleteSessionsAndCalls(['had-calls'])).toThrow(/blocked/);
      expect(repo.countLogRows(['had-calls'])).toBe(2);
    });

    it('does nothing for no ids', () => {
      world();
      expect(repo.deleteSessionsAndCalls([])).toEqual({ sessions: 0, calls: 0 });
    });
  });
});
