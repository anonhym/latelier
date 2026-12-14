import { randomUUID } from 'node:crypto';
import { describe, it, expect, afterEach, vi } from 'vitest';
import type { AgentSessionRow, AgentSessionsQuery } from '@shared/types';
import fs from 'node:fs';
import net from 'node:net';
import { createAgentHarness, type AgentHarness, type AgentHarnessOptions } from '../helpers/agentHarness';
import { connectAgent, handshakeLine, openSocket, type AgentConnection, type ConnectAgentOptions } from '../helpers/agentSocket';
import { cellType } from '../helpers/db';
import { sessionRecordFailedLine } from '../../electron/agent/handshake';
import { ConflictError, NotFoundError, ValidationError } from '../../electron/errors';
import { sessionSortKey } from '../../electron/agent/callQuery';
import { compareSessions } from '../../src/features/agents/sessionList';
import type { AgentReadLogEntry } from '../../electron/db/repositories/AgentReadLogRepo';

const MODERN = '2026-07-28';
const SHARED_ID = '2b1f6a3e-6f0e-4c1e-9b7a-0d6f7b5e9a11';

interface SessionDbRow {
  id: string;
  token_id: string | null;
  token_name: string | null;
  client_name: string | null;
  client_version: string | null;
  folder: Buffer | null;
  started_at: string;
  ended_at: string | null;
  end_reason: string | null;
}

/** The per-request envelope of the 2026-07-28 era. */
function envelope(extra: Record<string, unknown> = {}) {
  return {
    _meta: {
      'io.modelcontextprotocol/protocolVersion': MODERN,
      'io.modelcontextprotocol/clientCapabilities': {},
      ...extra,
    },
  };
}

const initialize = (id: number, clientInfo: Record<string, unknown> = { name: 'raw-client', version: '3.1' }) =>
  `${JSON.stringify({ jsonrpc: '2.0', id, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo } })}\n`;

/** A raw socket after the handshake: every line the app writes, and when it closes. */
async function rawSession(socketPath: string, handshake: string) {
  const socket = await openSocket(socketPath);
  const lines: string[] = [];
  let buffer = '';
  const waiters: Array<() => void> = [];
  socket.on('data', (c: Buffer) => {
    buffer += c.toString('utf8');
    for (let nl = buffer.indexOf('\n'); nl >= 0; nl = buffer.indexOf('\n')) {
      lines.push(buffer.slice(0, nl));
      buffer = buffer.slice(nl + 1);
    }
    for (const w of waiters.splice(0)) w();
  });
  socket.on('error', () => undefined);
  const closed = new Promise<void>((resolve) => socket.once('close', () => resolve()));
  socket.write(handshake);
  return {
    socket,
    lines,
    closed,
    /** Resolves once `n` lines have arrived. */
    async waitForLines(n: number): Promise<void> {
      while (lines.length < n) await new Promise<void>((resolve) => waiters.push(resolve));
    },
    send(id: number, method: string, params: Record<string, unknown>): void {
      socket.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    },
  };
}

async function until(check: () => boolean, ms = 3_000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('condition not met in time');
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe('Agent sessions (X27 §16.2–§16.4)', () => {
  let h: AgentHarness | null = null;
  const agents: AgentConnection[] = [];
  const sockets: net.Socket[] = [];

  afterEach(async () => {
    for (const a of agents.splice(0)) await a.close().catch(() => undefined);
    for (const s of sockets.splice(0)) s.destroy();
    await h?.cleanup();
    h = null;
  });

  async function start(options: AgentHarnessOptions = {}) {
    h = createAgentHarness(options);
    const added = h.svc.addToken('Claude Code');
    const socketPath = await h.enable();
    return { h, socketPath, token: added.token, tokenId: added.info.id };
  }

  async function agentFor(socketPath: string, token: string, options: ConnectAgentOptions = {}, clientInfo = { name: 'spec-client', version: '9.9' }) {
    const a = await connectAgent(socketPath, token, clientInfo, options);
    agents.push(a);
    return a;
  }

  const sessionRows = () => h!.tmp.db.prepare('SELECT * FROM agent_sessions ORDER BY started_at, id').all() as SessionDbRow[];

  describe('the row', () => {
    it('is written on initialize in the legacy era, with its client info, before the request is handled', async () => {
      const { socketPath, token, tokenId } = await start();
      await agentFor(socketPath, token, {}, { name: 'old-client', version: '1.5' });
      const [row] = sessionRows();
      expect(sessionRows()).toHaveLength(1);
      expect(row).toMatchObject({
        token_id: tokenId,
        token_name: 'Claude Code',
        client_name: 'old-client',
        client_version: '1.5',
        folder: null,
        ended_at: null,
        end_reason: null,
      });
      expect(Number.isNaN(Date.parse(row!.started_at))).toBe(false);
    });

    it('is written on the first request after discovery in the modern era, with the envelope client info', async () => {
      const { socketPath, token } = await start();
      const modern = await agentFor(socketPath, token, { modern: true }, { name: 'n'.repeat(300), version: '2.0' });
      await modern.client.listTools();
      expect(sessionRows()).toEqual([expect.objectContaining({ client_name: 'n'.repeat(128), client_version: '2.0', ended_at: null })]);
    });

    it('is never written for a discovery-only probe', async () => {
      const { socketPath, token } = await start();
      const raw = await rawSession(socketPath, handshakeLine(token));
      raw.send(1, 'server/discover', envelope());
      await raw.waitForLines(1);
      raw.socket.end();
      await raw.closed;
      await new Promise((r) => setTimeout(r, 50));
      expect(sessionRows()).toEqual([]);
      expect(h!.states.some((s) => s.sessions.length > 0)).toBe(false);
    });

    it('takes client info from discovery when the counted request carries none, and writes it only once', async () => {
      const { socketPath, token } = await start();
      const raw = await rawSession(socketPath, handshakeLine(token));
      sockets.push(raw.socket);
      raw.send(1, 'server/discover', envelope({ 'io.modelcontextprotocol/clientInfo': { name: 'probe', version: '1' } }));
      await raw.waitForLines(1);
      raw.send(2, 'tools/list', envelope());
      await raw.waitForLines(2);
      raw.send(3, 'tools/list', envelope({ 'io.modelcontextprotocol/clientInfo': { name: 'later', version: '2' } }));
      await raw.waitForLines(3);
      expect(sessionRows()).toEqual([expect.objectContaining({ client_name: 'probe', client_version: '1' })]);
    });

    it('records client info from the first later request that carries it', async () => {
      const { socketPath, token } = await start();
      const raw = await rawSession(socketPath, handshakeLine(token));
      sockets.push(raw.socket);
      raw.send(1, 'tools/list', envelope());
      await raw.waitForLines(1);
      expect(sessionRows()).toEqual([expect.objectContaining({ client_name: null, client_version: null })]);
      raw.send(2, 'tools/list', envelope({ 'io.modelcontextprotocol/clientInfo': { name: 'late', version: 7 } }));
      await raw.waitForLines(2);
      raw.send(3, 'tools/list', envelope({ 'io.modelcontextprotocol/clientInfo': { name: 'later', version: '2' } }));
      await raw.waitForLines(3);
      // A version that is not a string is recorded as absent, as everywhere else.
      expect(sessionRows()).toEqual([expect.objectContaining({ client_name: 'late', client_version: null })]);
      expect(h!.svc.getState().sessions[0]).toMatchObject({ clientName: 'late', clientVersion: null });
    });

    it('carries the session id on every Read Log row, and the live state counts the calls', async () => {
      const { socketPath, token } = await start();
      h!.addConnection(SHARED_ID, 'prod', { shared: false });
      const a = await agentFor(socketPath, token);
      await a.client.callTool({ name: 'list_connections', arguments: {} });
      await a.client.callTool({ name: 'find', arguments: { connectionId: SHARED_ID, database: 'd', collection: 'c' } });
      const [session] = sessionRows();
      const logged = h!.tmp.db.prepare('SELECT session_id, outcome FROM agent_read_log ORDER BY ts, rowid').all();
      expect(logged).toEqual([
        { session_id: session!.id, outcome: 'ok' },
        { session_id: session!.id, outcome: 'NOT_SHARED' },
      ]);
      const [live] = h!.svc.getState().sessions;
      expect(live).toMatchObject({ id: session!.id, callCount: 2, refusedCount: 1, clientName: 'spec-client' });
      expect(live!.lastCallAt).not.toBeNull();
      expect(h!.svc.getState().sessionCount).toBe(1);
      // One push per row, without the request.
      expect(h!.calls.map((c) => [c.sessionId, c.outcome])).toEqual([
        [session!.id, 'ok'],
        [session!.id, 'NOT_SHARED'],
      ]);
      for (const c of h!.calls) {
        expect(c).not.toHaveProperty('request');
        expect(c).not.toHaveProperty('requestJson');
      }
      // And the log reads back by session.
      expect(h!.svc.listCalls({ sessionId: session!.id, outcome: 'refused', limit: 10 }).map((r) => r.tool)).toEqual(['find']);
      expect(h!.svc.listSessions({ includeEnded: false, limit: 10 })).toEqual([
        expect.objectContaining({ id: session!.id, callCount: 2, refusedCount: 1, endedAt: null, endReason: null }),
      ]);
    });

    it('counts a refused and a failed call apart, live and stored, and no call as both', async () => {
      const { socketPath, token } = await start();
      // Shared and open, but the fake pool cannot open a client: the call fails, it is not refused.
      h!.addConnection(SHARED_ID, 'prod', { shared: true, status: 'connected' });
      const a = await agentFor(socketPath, token);
      await a.client.callTool({ name: 'find', arguments: { connectionId: '9c0e6c5e-1d3b-4f55-8a43-1b6f6d1f7c22', database: 'd', collection: 'c' } });
      await a.client.callTool({ name: 'find', arguments: { connectionId: SHARED_ID, database: 'd', collection: 'c' } });
      const [session] = sessionRows();
      const outcomes = (h!.tmp.db.prepare('SELECT outcome FROM agent_read_log ORDER BY ts, rowid').all() as Array<{ outcome: string }>).map((r) => r.outcome);
      expect(outcomes).toEqual(['NOT_SHARED', 'UNREACHABLE']);
      expect(h!.svc.getState().sessions[0]).toMatchObject({ id: session!.id, callCount: 2, refusedCount: 1, failedCount: 1 });
      expect(h!.svc.listSessions({ includeEnded: false, limit: 10 })).toEqual([
        expect.objectContaining({ id: session!.id, callCount: 2, refusedCount: 1, failedCount: 1 }),
      ]);
      expect(h!.svc.listCalls({ sessionId: session!.id, outcome: 'failed', limit: 10 }).map((r) => r.outcome)).toEqual(['UNREACHABLE']);
      expect(h!.svc.listCalls({ sessionId: session!.id, outcome: 'refused', limit: 10 }).map((r) => r.outcome)).toEqual(['NOT_SHARED']);
    });

    it('pushes the state at once when a session opens and when it closes', async () => {
      const { socketPath, token } = await start();
      const a = await agentFor(socketPath, token);
      await until(() => h!.states.at(-1)?.sessions.length === 1);
      expect(h!.states.at(-1)!.sessionCount).toBe(1);
      await a.close();
      await a.closed;
      await until(() => h!.states.at(-1)?.sessions.length === 0);
      expect(h!.states.at(-1)!.sessionCount).toBe(0);
    });
  });

  describe('the folder', () => {
    it('is stored sealed and cleaned, and the renderer only ever sees it with home as ~', async () => {
      const { socketPath, token } = await start({ homedir: '/Users/ann' });
      const raw = await rawSession(socketPath, handshakeLine(token, 2, '/Users/ann/Projects/shop\u0007-api'));
      sockets.push(raw.socket);
      raw.socket.write(initialize(1));
      await raw.waitForLines(1);
      const [row] = sessionRows();
      expect(cellType(h!.tmp.db, 'agent_sessions', 'folder', row!.id)).toBe('blob');
      expect(row!.folder!.toString('latin1')).not.toContain('Projects');
      expect(h!.sessionRepo.findById(row!.id)?.folder).toBe('/Users/ann/Projects/shop-api');
      const state = h!.svc.getState();
      expect(state.sessions).toEqual([expect.objectContaining({ folder: '~/Projects/shop-api', clientName: 'raw-client' })]);
      expect(h!.svc.listSessions({ includeEnded: true, limit: 5 })[0]!.folder).toBe('~/Projects/shop-api');
      expect(JSON.stringify(state)).not.toContain('/Users/ann');
      expect(JSON.stringify(h!.states)).not.toContain('/Users/ann');
    });

    it('is absent for a protocol 1 bridge and for a folder that cleans to nothing', async () => {
      const { socketPath, token } = await start();
      for (const handshake of [handshakeLine(token, 1), handshakeLine(token, 2, '\u0001\u0002')]) {
        const raw = await rawSession(socketPath, handshake);
        sockets.push(raw.socket);
        raw.socket.write(initialize(1));
        await raw.waitForLines(1);
      }
      expect(sessionRows().map((r) => r.folder)).toEqual([null, null]);
    });

    it('never reaches the app log', async () => {
      const { socketPath, token } = await start();
      const raw = await rawSession(socketPath, handshakeLine(token, 2, '/very/secret/project'));
      sockets.push(raw.socket);
      raw.socket.write(initialize(1));
      await raw.waitForLines(1);
      for (const level of ['debug', 'info', 'warn', 'error'] as const) {
        expect(JSON.stringify(vi.mocked(h!.log[level]).mock.calls)).not.toContain('secret');
      }
    });
  });

  describe('ending', () => {
    async function oneSession() {
      const started = await start();
      const a = await agentFor(started.socketPath, started.token);
      const [row] = sessionRows();
      return { ...started, a, id: row!.id };
    }

    const ended = (id: string) => h!.sessionRepo.findById(id);

    it('records client-closed when the client goes away', async () => {
      const { a, id } = await oneSession();
      await a.close();
      await until(() => ended(id)?.endedAt != null);
      expect(ended(id)).toMatchObject({ endReason: 'client-closed' });
      expect(h!.svc.getState().sessions).toEqual([]);
    });

    it('records user-ended when the user ends it, and refuses a session that is not live', async () => {
      const { a, id } = await oneSession();
      expect(h!.svc.endSession(id)).toEqual({ ok: true });
      await a.closed;
      await until(() => ended(id)?.endedAt != null);
      expect(ended(id)).toMatchObject({ endReason: 'user-ended' });
      expect(() => h!.svc.endSession(id)).toThrow(NotFoundError);
      expect(() => h!.svc.endSession('00000000-0000-4000-8000-000000000000')).toThrow(NotFoundError);
    });

    it('records token-revoked when its token is revoked', async () => {
      const { a, id, tokenId } = await oneSession();
      h!.svc.revokeTokenAndNotify(tokenId);
      await a.closed;
      await until(() => ended(id)?.endedAt != null);
      expect(ended(id)).toMatchObject({ endReason: 'token-revoked' });
    });

    it('records token-revoked when the runner ends it because the token row went away', async () => {
      const { a, id, tokenId } = await oneSession();
      h!.tokenRepo.deleteById(tokenId);
      await a.client.callTool({ name: 'list_connections', arguments: {} });
      await a.closed;
      await until(() => ended(id)?.endedAt != null);
      expect(ended(id)).toMatchObject({ endReason: 'token-revoked' });
    });

    it('records access-off when Agent Access goes off', async () => {
      const { a, id } = await oneSession();
      await h!.disable();
      await a.closed;
      expect(ended(id)).toMatchObject({ endReason: 'access-off' });
    });

    it('records app-quit when the app stops', async () => {
      const { a, id } = await oneSession();
      const harness = h!;
      await harness.svc.stop();
      await a.closed;
      expect(harness.sessionRepo.findById(id)).toMatchObject({ endReason: 'app-quit' });
      harness.tmp.cleanup();
      fs.rmSync(harness.tmp.dir, { recursive: true, force: true });
      h = null;
    });

    it('tells a main-process subscriber why each session ended', async () => {
      const { a, id } = await oneSession();
      const seen: Array<[string, string]> = [];
      const off = h!.svc.onSessionEnded((sessionId, reason) => seen.push([sessionId, reason]));
      h!.svc.endSession(id);
      await a.closed;
      await until(() => seen.length === 1);
      expect(seen).toEqual([[id, 'user-ended']]);
      off();
    });

    it('closes a row a crash left open as unknown, at launch, with Agent Access off', async () => {
      let orphan = '';
      h = createAgentHarness({
        beforeService: ({ sessionRepo }) => {
          orphan = '11111111-1111-4111-8111-111111111111';
          sessionRepo.insert({
            id: orphan,
            tokenId: 't',
            tokenName: 'Claude',
            clientName: null,
            clientVersion: null,
            folder: null,
            startedAt: '2026-11-26T10:00:00.000Z',
          });
        },
      });
      const row = h.sessionRepo.findById(orphan);
      expect(row).toMatchObject({ endReason: 'unknown' });
      expect(Date.parse(row!.endedAt!)).toBeGreaterThan(Date.parse('2026-11-26T10:00:00.000Z'));
    });
  });

  describe('when the end cannot be written', () => {
    it('leaves the open row out of the session list, live or not, so it agrees with the live set', async () => {
      const started = await start({
        makeSessionRepo: (real) =>
          Object.assign(Object.create(real) as typeof real, {
            close: () => {
              throw new Error('disk full');
            },
          }),
      });
      await agentFor(started.socketPath, started.token);
      const gone = await agentFor(started.socketPath, started.token);
      await until(() => h!.svc.getState().sessions.length === 2);
      await gone.close();
      await until(() => h!.svc.getState().sessions.length === 1);
      // The row is still open in the database: the end was never written.
      expect(sessionRows().filter((r) => r.ended_at === null)).toHaveLength(2);
      const liveIds = h!.svc.getState().sessions.map((s) => s.id);
      expect(h!.svc.listSessions({ includeEnded: false, limit: 10 }).map((r) => r.id)).toEqual(liveIds);
      expect(h!.svc.listSessions({ includeEnded: true, limit: 10 }).map((r) => r.id)).toEqual(liveIds);
      expect(liveIds).toHaveLength(1);
      // The newest row is the one left out: a page of one still reaches the live session past it,
      // rather than coming back empty as though nothing were older.
      expect(h!.svc.listSessions({ includeEnded: true, limit: 1 }).map((r) => r.id)).toEqual(liveIds);
      expect(vi.mocked(h!.log.error)).toHaveBeenCalledWith('agent', 'could not record the end of an Agent session', { errName: 'Error' });
    });
  });

  describe('when the row cannot be written', () => {
    const failing: AgentHarnessOptions = {
      makeSessionRepo: (real) =>
        Object.assign(Object.create(real) as typeof real, {
          insert: () => {
            throw new Error('disk full');
          },
        }),
    };

    it('answers the first request with the fixed -32003 line straight on the socket, and ends it', async () => {
      const { socketPath, token } = await start(failing);
      const raw = await rawSession(socketPath, handshakeLine(token));
      sockets.push(raw.socket);
      // A second request in the same chunk must not reach the SDK either.
      raw.socket.write(initialize(7) + `${JSON.stringify({ jsonrpc: '2.0', id: 8, method: 'tools/list', params: {} })}\n`);
      await raw.closed;
      expect(raw.lines).toEqual([sessionRecordFailedLine(7).trimEnd()]);
      expect(h!.svc.sessionCount).toBe(0);
      expect(h!.states.some((s) => s.sessions.length > 0)).toBe(false);
      expect(h!.log.info).not.toHaveBeenCalledWith('agent', 'session opened', expect.anything());
      // Once: the request behind it in the chunk was dropped unread, not tried again.
      expect(vi.mocked(h!.log.error).mock.calls.filter((c) => c[1] === 'could not record the Agent session')).toEqual([
        ['agent', 'could not record the Agent session', { errName: 'Error' }],
      ]);
      expect(JSON.stringify(vi.mocked(h!.log.error).mock.calls)).not.toContain('disk full');
    });

    it('does the same after a server/discover reply on the same socket, with that request id', async () => {
      const { socketPath, token } = await start(failing);
      const raw = await rawSession(socketPath, handshakeLine(token));
      sockets.push(raw.socket);
      raw.send(1, 'server/discover', envelope());
      await raw.waitForLines(1);
      expect(JSON.parse(raw.lines[0]!)).toMatchObject({ id: 1, result: expect.any(Object) });
      raw.send(2, 'tools/list', envelope());
      await raw.closed;
      expect(raw.lines).toHaveLength(2);
      expect(raw.lines[1]).toBe(sessionRecordFailedLine(2).trimEnd());
      expect(h!.svc.sessionCount).toBe(0);
    });

    it('keeps a string request id as the client sent it', async () => {
      const { socketPath, token } = await start(failing);
      const raw = await rawSession(socketPath, handshakeLine(token));
      sockets.push(raw.socket);
      raw.socket.write(`${JSON.stringify({ jsonrpc: '2.0', id: 'req-"1"', method: 'tools/list', params: envelope() })}\n`);
      await raw.closed;
      expect(raw.lines).toEqual([sessionRecordFailedLine('req-"1"').trimEnd()]);
    });
  });
});

describe('Sessions at scale through the service (X27 §17.6, §17.7)', () => {
  let h: AgentHarness | null = null;
  const agents: AgentConnection[] = [];

  afterEach(async () => {
    for (const a of agents.splice(0)) await a.close().catch(() => undefined);
    await h?.cleanup();
    h = null;
  });

  const at = (sec: number) => new Date(Date.UTC(2026, 10, 1, 10, 0, sec)).toISOString();

  function logRow(sessionId: string | null, ts: string, over: Partial<AgentReadLogEntry> = {}): AgentReadLogEntry {
    return {
      sessionId,
      ts,
      tokenId: 't1',
      tokenName: 'Claude',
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
      outcome: 'ok',
      truncated: false,
      ...over,
    };
  }

  /** Seeds an ended (or, with `ended: false`, an open) session of an Agent with `calls` rows. */
  function seed(
    id: string,
    over: { tokenId?: string; sec?: number; calls?: number; folder?: string | null; ended?: boolean; outcomes?: AgentReadLogEntry['outcome'][] } = {},
  ) {
    const startedAt = at(over.sec ?? 0);
    h!.sessionRepo.insert({
      id,
      tokenId: over.tokenId ?? 't1',
      tokenName: 'Claude',
      clientName: null,
      clientVersion: null,
      folder: over.folder === undefined ? null : over.folder,
      startedAt,
    });
    const n = over.calls ?? 0;
    for (let i = 0; i < n; i++) h!.readLogRepo.insert(logRow(id, at((over.sec ?? 0) + i + 1), { outcome: over.outcomes?.[i] ?? 'ok' }));
    if (over.ended !== false) h!.sessionRepo.close(id, at((over.sec ?? 0) + 60), 'client-closed');
  }

  async function startWithAgent() {
    h = createAgentHarness({ homedir: '/Users/spec' });
    const added = h.svc.addToken('Claude Code');
    const socketPath = await h.enable();
    return { socketPath, token: added.token, tokenId: added.info.id };
  }

  describe('list-sessions', () => {
    interface Spec {
      id: string;
      sec: number;
      calls: number;
      folder: string;
      tokenId: string;
    }
    let specs: Spec[];

    function seedFive00() {
      h = createAgentHarness({ homedir: '/Users/spec' });
      specs = [];
      for (let i = 0; i < 500; i++) {
        const id = randomUUID();
        // Twenty sessions share each of 25 starts; calls run 0 to 6 with 0 on 60% of them.
        const spec: Spec = {
          id,
          sec: i % 25,
          calls: i % 5 < 3 ? 0 : 1 + (i % 7),
          folder: i % 3 === 0 ? `/Users/spec/Projects/Shop-${i}` : i % 3 === 1 ? `/Users/spec/Work/billing-${i}` : `/srv/data-${i}`,
          tokenId: i % 2 === 0 ? 't1' : 't2',
        };
        specs.push(spec);
        seed(id, { sec: spec.sec, calls: spec.calls, folder: spec.folder, tokenId: spec.tokenId });
      }
    }

    const sortKeyOf = (spec: Spec, sort: NonNullable<AgentSessionsQuery['sort']>): string | number =>
      sort === 'started' ? at(spec.sec) : sort === 'lastCall' ? (spec.calls > 0 ? at(spec.sec + spec.calls) : at(spec.sec)) : spec.calls;
    const expectedOrder = (rows: Spec[], sort: NonNullable<AgentSessionsQuery['sort']>) =>
      [...rows]
        .sort((a, b) => {
          const ka = sortKeyOf(a, sort);
          const kb = sortKeyOf(b, sort);
          if (ka !== kb) return ka < kb ? 1 : -1;
          return a.id < b.id ? 1 : -1;
        })
        .map((r) => r.id);

    /** Pages to the end the way the Agent page does: on until a page comes back empty. */
    function pageToEnd(query: Omit<AgentSessionsQuery, 'limit' | 'before'>, limit = 37): AgentSessionRow[] {
      const out: AgentSessionRow[] = [];
      let before: AgentSessionsQuery['before'];
      for (let guard = 0; guard < 200; guard++) {
        const page = h!.svc.listSessions({ ...query, limit, ...(before ? { before } : {}) });
        if (page.length === 0) return out;
        out.push(...page);
        const last = page[page.length - 1]!;
        before = { key: sessionSortKey(last, query.sort), id: last.id };
      }
      throw new Error('paging did not end');
    }

    it.each(['started', 'lastCall', 'calls'] as const)('pages 500 sessions by %s with tied keys: no gap, no repeat, in-memory order', (sort) => {
      seedFive00();
      const rows = pageToEnd({ includeEnded: true, sort });
      expect(rows.map((r) => r.id)).toEqual(expectedOrder(specs, sort));
    });

    it.each(['started', 'lastCall', 'calls'] as const)(
      'orders ties by %s the way the renderer does: compareSessions agrees with the repository, id by id',
      (sort) => {
        h = createAgentHarness({ homedir: '/Users/spec' });
        // Ids that a locale compare would put elsewhere than SQLite's byte order does: capitals, a hyphen, digits, an accent.
        const idsOf = ['a1', 'B1', 'c-9', 'c1', 'C1', 'É1', 'e1', 'é1', 'Z9', 'z9', '_x', '~y', '0', '10', '9', 'a', 'A', 'ab', 'aB', 'a-b', 'a b'];
        // Three groups tie on every key: the same start and no call; the same start and calls; the same last call from different starts.
        idsOf.forEach((id, i) => {
          const group = i % 3;
          if (group === 0) seed(id, { sec: 5, calls: 0 });
          else if (group === 1) seed(id, { sec: 5, calls: 2 });
          else seed(id, { sec: 4 - (i % 2), calls: 3 + (i % 2) });
        });
        const stored = h.svc.listSessions({ includeEnded: true, sort, limit: 200 });
        expect(stored).toHaveLength(idsOf.length);
        const rendered = [...stored].reverse().sort(compareSessions(sort));
        expect(rendered.map((r) => r.id)).toEqual(stored.map((r) => r.id));
        // The ties are real: the sort alone does not decide the order.
        const keys = stored.map((r) => sessionSortKey(r, sort));
        expect(new Set(keys).size).toBeLessThan(stored.length);
      },
    );

    it.each(['started', 'lastCall', 'calls'] as const)('hides the ended empty sessions by %s, and the problems filter keeps only sessions with one', (sort) => {
      seedFive00();
      const shown = pageToEnd({ includeEnded: true, sort, hideEmpty: true });
      expect(shown.map((r) => r.id)).toEqual(expectedOrder(specs.filter((s) => s.calls > 0), sort));
      // Every seeded call is ok: no session has a problem.
      expect(pageToEnd({ includeEnded: true, sort, hasProblems: true })).toEqual([]);
    });

    it('matches the folder against its display form, any case, across short pages, and keeps the cursor on the last row scanned', () => {
      seedFive00();
      const display = (spec: Spec) => spec.folder.replace('/Users/spec', '~');
      const wanted = specs.filter((s) => display(s).toLowerCase().includes('shop-'));
      expect(wanted.length).toBe(Math.ceil(500 / 3));
      for (const needle of ['SHOP-', 'shop-']) {
        const rows = pageToEnd({ includeEnded: true, sort: 'calls', folder: needle });
        expect(rows.map((r) => r.id)).toEqual(expectedOrder(wanted, 'calls'));
        for (const r of rows) expect(r.folder).toMatch(/^~\/Projects\/Shop-\d+$/);
      }
      // Pages of 5 over a third-sized match set are full, however many rows were scanned to fill them.
      const small = h!.svc.listSessions({ includeEnded: true, folder: 'shop-', limit: 5 });
      expect(small).toHaveLength(5);
    });

    it('never matches the folder against the raw path: the home directory is shown as ~', () => {
      seedFive00();
      expect(h!.svc.listSessions({ includeEnded: true, folder: 'users/spec', limit: 10 })).toEqual([]);
      expect(h!.svc.listSessions({ includeEnded: true, folder: '~/projects', limit: 3 })).toHaveLength(3);
      expect(h!.svc.listSessions({ includeEnded: true, folder: '/srv/data-', limit: 3 })).toHaveLength(3);
    });

    it('leaves a session with no folder out of a folder search, and combines the folder with the Agent and the sort', () => {
      seedFive00();
      seed('no-folder', { sec: 1, calls: 3, folder: null });
      const rows = pageToEnd({ includeEnded: true, folder: 'billing', tokenId: 't1', sort: 'started' });
      const wanted = specs.filter((s) => s.tokenId === 't1' && s.folder.includes('billing'));
      expect(rows.map((r) => r.id)).toEqual(expectedOrder(wanted, 'started'));
      expect(rows.some((r) => r.id === 'no-folder')).toBe(false);
    });

    it('scans a folder search in batches of 200, not of the page: a search that matches nothing reads 500 sessions in three queries', () => {
      seedFive00();
      const list = vi.spyOn(h!.sessionRepo, 'list');
      expect(h!.svc.listSessions({ includeEnded: true, folder: 'matches-nothing', limit: 20 })).toEqual([]);
      expect(list.mock.calls.map(([q]) => q.limit)).toEqual([200, 200, 200]);
      list.mockClear();
      // Without a folder the batch is the page, as before.
      h!.svc.listSessions({ includeEnded: true, limit: 20 });
      expect(list.mock.calls.map(([q]) => q.limit)).toEqual([20]);
    });

    it('refuses a cursor key of the wrong type for the sort', () => {
      h = createAgentHarness();
      expect(() => h!.svc.listSessions({ includeEnded: true, limit: 5, sort: 'calls', before: { key: 'x', id: 'i' } })).toThrow(ValidationError);
      expect(() => h!.svc.listSessions({ includeEnded: true, limit: 5, sort: 'lastCall', before: { key: 3, id: 'i' } })).toThrow(ValidationError);
      expect(() => h!.svc.listSessions({ includeEnded: true, limit: 5, before: { key: 3, id: 'i' } })).toThrow(/cursor key/);
      expect(h.svc.listSessions({ includeEnded: true, limit: 5, sort: 'calls', before: { key: 3, id: 'i' } })).toEqual([]);
    });

    it('shows a live session with no call when empty ones are hidden, and drops an open row the server does not hold', async () => {
      const { socketPath, token } = await startWithAgent();
      seed('ended-empty', { sec: 1, calls: 0 });
      seed('ended-calls', { sec: 2, calls: 2 });
      seed('unheld-open', { sec: 3, calls: 0, ended: false });
      const a = await connectAgent(socketPath, token, { name: 'spec-client', version: '1' });
      agents.push(a);
      const live = h!.svc.getState().sessions[0]!;
      expect(live.callCount).toBe(0);
      for (const sort of ['started', 'lastCall', 'calls'] as const) {
        const ids = pageToEnd({ includeEnded: true, hideEmpty: true, sort }).map((r) => r.id);
        expect(ids).toContain(live.id);
        expect(ids).toContain('ended-calls');
        expect(ids).not.toContain('ended-empty');
        expect(ids).not.toContain('unheld-open');
      }
    });
  });

  describe('token session counts', () => {
    it('count a token’s sessions and its empty ended ones, and follow a session opening, ending and a clear', async () => {
      const { socketPath, token, tokenId } = await startWithAgent();
      const counts = () => {
        const t = h!.svc.getState().tokens.find((x) => x.id === tokenId)!;
        return [t.sessionCount, t.emptySessionCount];
      };
      expect(counts()).toEqual([0, 0]);
      seed('old-empty', { tokenId, sec: 1, calls: 0 });
      seed('old-calls', { tokenId, sec: 2, calls: 2 });
      seed('other-agent', { tokenId: 'someone-else', sec: 3, calls: 0 });
      // Seeded behind the service's back: it counts only when something drops its cached read.
      const a = await connectAgent(socketPath, token, { name: 'spec-client', version: '1' });
      agents.push(a);
      await until(() => h!.states.at(-1)?.sessions.length === 1);
      // The pushed state, not a later read, has the session just opened.
      expect(h!.states.at(-1)!.tokens.find((t) => t.id === tokenId)).toMatchObject({ sessionCount: 3, emptySessionCount: 1 });
      await a.close();
      await a.closed;
      await until(() => h!.states.at(-1)?.sessions.length === 0);
      // It ended with no call: now empty.
      expect(h!.states.at(-1)!.tokens.find((t) => t.id === tokenId)).toMatchObject({ sessionCount: 3, emptySessionCount: 2 });
      h!.answers.push(1);
      expect(await h!.svc.clearSessions({ scope: 'empty', tokenId })).toEqual({ sessions: 2, calls: 0 });
      expect(h!.states.at(-1)!.tokens.find((t) => t.id === tokenId)).toMatchObject({ sessionCount: 1, emptySessionCount: 0 });
      expect(counts()).toEqual([1, 0]);
    });

    it('count only the sessions the lists show: an open row the server does not hold is left out', async () => {
      h = createAgentHarness();
      const tokenId = h.svc.addToken('A').info.id;
      seed('ended', { tokenId, sec: 1, calls: 1 });
      seed('unheld-open', { tokenId, sec: 2, calls: 0, ended: false });
      const token = h.svc.getState().tokens.find((t) => t.id === tokenId)!;
      expect(token).toMatchObject({ sessionCount: 1, emptySessionCount: 0 });
      expect(h!.svc.listSessions({ includeEnded: true, tokenId, limit: 10 })).toHaveLength(token.sessionCount);
    });

    it('follow a call that finishes after its session ended: the late row drops the cached count', async () => {
      const { socketPath, token, tokenId } = await startWithAgent();
      const a = await connectAgent(socketPath, token, { name: 'spec-client', version: '1' });
      agents.push(a);
      await until(() => h!.svc.getState().sessions.length === 1);
      const sessionId = h!.svc.getState().sessions[0]!.id;
      await a.close();
      await a.closed;
      await until(() => h!.states.at(-1)?.sessions.length === 0);
      // The state read after the close fills the cache: the session ended with no call.
      expect(h!.svc.getState().tokens.find((t) => t.id === tokenId)).toMatchObject({ sessionCount: 1, emptySessionCount: 1 });
      // The call's row lands now, through the runner's own path: the counter moves, and so must the cache.
      const row = logRow(sessionId, at(5), { tokenId });
      const id = h!.readLogRepo.insert(row);
      (h!.svc as unknown as { onRowWritten(r: unknown, answered: boolean): void }).onRowWritten({ ...row, id, serverCode: null, codeName: null }, false);
      expect(h!.svc.getState().tokens.find((t) => t.id === tokenId)).toMatchObject({ sessionCount: 1, emptySessionCount: 0 });
    });

    it('keep a row written for a session that no longer exists, and move no counter', async () => {
      h = createAgentHarness();
      const { info } = h.svc.addToken('A');
      seed('gone', { tokenId: info.id, sec: 1, calls: 0 });
      h.answers.push(1);
      expect(await h.svc.clearSessions({ scope: 'empty' })).toEqual({ sessions: 1, calls: 0 });
      h.readLogRepo.insert(logRow('gone', at(5)));
      expect(h.readLogRepo.listCalls({ sessionId: 'gone', outcome: 'all', limit: 5 })).toHaveLength(1);
      expect(h.sessionRepo.findById('gone')).toBeNull();
      expect(h.svc.getState().tokens.find((t) => t.id === info.id)).toMatchObject({ sessionCount: 0, emptySessionCount: 0 });
    });

    it('are zero for a token just made, and carried by the info a rename or a regeneration returns', () => {
      h = createAgentHarness();
      const { info } = h.svc.addToken('A');
      expect(info).toMatchObject({ sessionCount: 0, emptySessionCount: 0 });
      seed('s1', { tokenId: info.id, calls: 0 });
      seed('s2', { tokenId: info.id, calls: 3 });
      expect(h.svc.renameToken(info.id, 'B')).toMatchObject({ name: 'B', sessionCount: 2, emptySessionCount: 1 });
      expect(h.svc.regenerateToken(info.id).info).toMatchObject({ sessionCount: 2, emptySessionCount: 1 });
    });
  });

  describe('get-session', () => {
    it('answers null for an unknown id and for an open row the server does not hold', () => {
      h = createAgentHarness();
      seed('unheld', { calls: 0, ended: false });
      expect(h.svc.getSession('nobody')).toBeNull();
      expect(h.svc.getSession('unheld')).toBeNull();
    });

    it('returns the session with its counts and its folder in display form only', () => {
      h = createAgentHarness({ homedir: '/Users/spec' });
      seed('s1', { sec: 5, calls: 3, folder: '/Users/spec/Projects/shop', outcomes: ['ok', 'NOT_OPEN', 'TIMEOUT'] });
      const detail = h.svc.getSession('s1')!;
      expect(detail.session).toMatchObject({ id: 's1', folder: '~/Projects/shop', callCount: 3, refusedCount: 1, failedCount: 1, endReason: 'client-closed' });
      expect(JSON.stringify(detail)).not.toContain('/Users/spec');
      expect(detail).toMatchObject({ olderId: null, newerId: null });
    });

    it('names the Agent’s previous and next sessions by start, skipping empty ended ones, over ties, and no other Agent’s', () => {
      h = createAgentHarness();
      seed('a', { sec: 1, calls: 1 });
      seed('b', { sec: 2, calls: 0 });
      seed('c', { sec: 3, calls: 1 });
      seed('d', { sec: 3, calls: 1 });
      seed('e', { sec: 3, calls: 0 });
      seed('f', { sec: 4, calls: 2 });
      seed('x', { sec: 3, calls: 5, tokenId: 't2' });
      const ids = (id: string) => {
        const d = h!.svc.getSession(id)!;
        return [d.olderId, d.newerId];
      };
      expect(ids('a')).toEqual([null, 'c']);
      // c and d share a start, e too but is empty: ties break on id, empties are skipped.
      expect(ids('c')).toEqual(['a', 'd']);
      expect(ids('d')).toEqual(['c', 'f']);
      expect(ids('f')).toEqual(['d', null]);
      // An empty ended session is still readable, and has neighbours around its place.
      expect(ids('b')).toEqual(['a', 'c']);
      expect(ids('x')).toEqual([null, null]);
    });

    it('steps over an open row the server does not hold', () => {
      h = createAgentHarness();
      seed('a', { sec: 1, calls: 1 });
      seed('ghost', { sec: 2, calls: 1, ended: false });
      seed('z', { sec: 3, calls: 1 });
      expect(h.svc.getSession('z')).toMatchObject({ olderId: 'a' });
      expect(h.svc.getSession('a')).toMatchObject({ newerId: 'z' });
    });
  });

  describe('session-reached', () => {
    it('answers one entry per Connection the session named', () => {
      h = createAgentHarness();
      seed('s1', { calls: 0 });
      const row = (connectionId: string, name: string, outcome: AgentReadLogEntry['outcome'], sec: number) =>
        h!.readLogRepo.insert(logRow('s1', at(sec), { connectionId, connectionName: name, outcome }));
      row('c1', 'Orders', 'ok', 1);
      row('c1', 'Orders', 'TIMEOUT', 2);
      row('c2', 'Billing', 'NOT_OPEN', 3);
      row('c3', 'Audit', 'ok', 4);
      expect(h.svc.sessionReached('s1').map((r) => [r.connectionId, r.calls, r.refused, r.failed, r.lastProblem])).toEqual([
        ['c3', 1, 0, 0, null],
        ['c2', 1, 1, 0, 'NOT_OPEN'],
        ['c1', 2, 0, 1, 'TIMEOUT'],
      ]);
      expect(h.svc.sessionReached('other')).toEqual([]);
    });
  });

  describe('clear-sessions', () => {
    const backing = (db: AgentHarness['tmp']['db'], status: string, sessionId: string | null) => {
      const id = randomUUID();
      db.prepare(
        `INSERT INTO agent_proposals (id, kind, status, connection_id, connection_name, source_db, source_collection, source_field,
           target_db, target_collection, target_field, pair_key, created_at, expires_at)
         VALUES (?, 'reference_rule', ?, 'c1', 'Orders', 'a', 'b', 'c', 'a', 'd', 'e', ?, ?, ?)`,
      ).run(id, status, id, at(1), at(59));
      db.prepare(`INSERT INTO agent_proposal_backers (id, proposal_id, token_id, session_id, reason, created_at) VALUES (?, ?, 't1', ?, x'00', ?)`).run(
        randomUUID(),
        id,
        sessionId,
        at(1),
      );
    };
    const sessionIds = () => (h!.tmp.db.prepare('SELECT id FROM agent_sessions ORDER BY id').all() as { id: string }[]).map((r) => r.id);

    function world() {
      h = createAgentHarness();
      seed('empty-1', { sec: 1, calls: 0 });
      seed('empty-2', { sec: 2, calls: 0 });
      seed('had-calls', { sec: 3, calls: 4 });
      seed('open-live', { sec: 4, calls: 2, ended: false });
      seed('other', { sec: 5, calls: 0, tokenId: 't2' });
      h.readLogRepo.insert(logRow(null, at(9)));
      h.readLogRepo.insert(logRow('no-such-session', at(9)));
    }

    it('asks first, in main, with the counts and the spec’s words, and deletes only after the confirm', async () => {
      world();
      h!.answers.push(1);
      const result = await h!.svc.clearSessions({ scope: 'ended' });
      expect(result).toEqual({ sessions: 4, calls: 4 });
      expect(h!.boxes).toHaveLength(1);
      expect(h!.boxes[0]).toMatchObject({
        type: 'warning',
        buttons: ['Cancel', 'Delete'],
        defaultId: 0,
        cancelId: 0,
        message: 'Delete 4 ended sessions and their 4 Agent Read Log rows? This cannot be undone.',
      });
      expect(sessionIds()).toEqual(['open-live']);
    });

    it('does nothing at all on cancel, whichever button index is not the Delete one', async () => {
      world();
      for (const response of [0, 2]) {
        h!.answers.push(response);
        expect(await h!.svc.clearSessions({ scope: 'ended' })).toEqual({ cancelled: true });
      }
      expect(sessionIds()).toHaveLength(5);
      expect(h!.readLogRepo.count()).toBe(4 + 2 + 2);
    });

    it('does not ask when nothing matches, and says so', async () => {
      h = createAgentHarness();
      seed('live', { calls: 0, ended: false });
      expect(await h.svc.clearSessions({ scope: 'ended' })).toEqual({ sessions: 0, calls: 0 });
      expect(h.boxes).toEqual([]);
    });

    it('empty scope deletes only ended sessions with no call, and the rows of none', async () => {
      world();
      h!.answers.push(1);
      expect(await h!.svc.clearSessions({ scope: 'empty' })).toEqual({ sessions: 3, calls: 0 });
      expect(sessionIds()).toEqual(['had-calls', 'open-live']);
      expect(h!.boxes[0]!.message).toBe('Delete 3 ended sessions? This cannot be undone.');
    });

    it('limits itself to one Agent when given its token', async () => {
      world();
      h!.answers.push(1);
      expect(await h!.svc.clearSessions({ scope: 'ended', tokenId: 't2' })).toEqual({ sessions: 1, calls: 0 });
      expect(sessionIds()).toEqual(['empty-1', 'empty-2', 'had-calls', 'open-live']);
    });

    it('olderThan deletes only sessions that ended before the cutoff', async () => {
      h = createAgentHarness();
      const day = 86_400_000;
      const endedDaysAgo = (id: string, days: number, calls: number) => {
        seed(id, { calls, sec: 0 });
        h!.tmp.db.prepare('UPDATE agent_sessions SET ended_at = ? WHERE id = ?').run(new Date(Date.now() - days * day).toISOString(), id);
      };
      endedDaysAgo('old', 45, 2);
      endedDaysAgo('borderline', 29, 1);
      endedDaysAgo('fresh', 1, 0);
      h.answers.push(1);
      expect(await h.svc.clearSessions({ scope: 'olderThan', days: 30 })).toEqual({ sessions: 1, calls: 2 });
      expect(sessionIds()).toEqual(['borderline', 'fresh']);
      await expect(h.svc.clearSessions({ scope: 'olderThan' })).rejects.toThrow(ValidationError);
      await expect(h.svc.clearSessions({ scope: 'ended', days: 3 })).rejects.toThrow(ValidationError);
    });

    it('never deletes a live session, one backing a pending or later Proposal, or rows with no session', async () => {
      world();
      backing(h!.tmp.db, 'pending', 'had-calls');
      backing(h!.tmp.db, 'later', 'empty-1');
      backing(h!.tmp.db, 'accepted', 'empty-2');
      h!.answers.push(1);
      expect(await h!.svc.clearSessions({ scope: 'ended' })).toEqual({ sessions: 2, calls: 0 });
      expect(sessionIds()).toEqual(['empty-1', 'had-calls', 'open-live']);
      const orphanRows = h!.tmp.db.prepare('SELECT COUNT(*) AS n FROM agent_read_log WHERE session_id IS NULL OR session_id = ?').get('no-such-session') as { n: number };
      expect(orphanRows.n).toBe(2);
      expect(h!.readLogRepo.listCalls({ outcome: 'all', sessionId: 'had-calls', limit: 10 })).toHaveLength(4);
    });

    it('deletes exactly the sessions it counted: one that ends while the dialog is up is kept', async () => {
      world();
      h!.onBox = () => {
        // The live session ends, empty-handed of nothing: it had calls, and was not counted.
        h!.sessionRepo.close('open-live', at(70), 'client-closed');
      };
      h!.answers.push(1);
      expect(await h!.svc.clearSessions({ scope: 'ended' })).toEqual({ sessions: 4, calls: 4 });
      expect(sessionIds()).toEqual(['open-live']);
    });

    it('keeps, under the empty scope, a session that gained a call while the dialog was up, and its row', async () => {
      world();
      let release!: () => void;
      h!.dialogHold = new Promise<void>((resolve) => (release = resolve));
      h!.answers.push(1);
      const clearing = h!.svc.clearSessions({ scope: 'empty' });
      // A call still running when its session ended writes its row after the end.
      await vi.waitFor(() => expect(h!.boxes).toHaveLength(1));
      expect(h!.boxes[0]!.message).toBe('Delete 3 ended sessions? This cannot be undone.');
      h!.readLogRepo.insert(logRow('empty-1', at(80)));
      release();
      // empty-2 and other still go; empty-1 now has a call.
      expect(await clearing).toEqual({ sessions: 2, calls: 0 });
      expect(sessionIds()).toEqual(['empty-1', 'had-calls', 'open-live']);
      expect(h!.readLogRepo.listCalls({ outcome: 'all', sessionId: 'empty-1', limit: 10 })).toHaveLength(1);
    });

    it('is one question while its dialog is up: the same request joins it, a different one is refused with a conflict', async () => {
      world();
      let release!: () => void;
      h!.dialogHold = new Promise<void>((resolve) => (release = resolve));
      h!.answers.push(1);
      const first = h!.svc.clearSessions({ scope: 'ended' });
      const same = h!.svc.clearSessions({ scope: 'ended' });
      // Not { cancelled: true }: the renderer could not tell that from the user pressing Cancel.
      await expect(h!.svc.clearSessions({ scope: 'empty' })).rejects.toThrow(ConflictError);
      await expect(h!.svc.clearSessions({ scope: 'ended', tokenId: 't2' })).rejects.toThrow(/already being confirmed/);
      release();
      const [a, b] = await Promise.all([first, same]);
      expect(a).toEqual(b);
      expect(a).toEqual({ sessions: 4, calls: 4 });
      expect(h!.boxes).toHaveLength(1);
      // Once answered, a different request is a new question again.
      h!.dialogHold = null;
      h!.answers.push(0);
      expect(await h!.svc.clearSessions({ scope: 'empty' })).toEqual({ sessions: 0, calls: 0 });
    });

    it('words the dialog by the counts: one session, one row, and no row to delete', async () => {
      h = createAgentHarness();
      seed('a', { sec: 1, calls: 1 });
      seed('b', { sec: 2, calls: 0 });
      seed('c', { sec: 3, calls: 0 });
      h.answers.push(0, 0, 0, 0);
      await h.svc.clearSessions({ scope: 'empty' });
      await h.svc.clearSessions({ scope: 'empty', tokenId: 'nobody' });
      expect(h.boxes.map((b) => b.message)).toEqual(['Delete 2 ended sessions? This cannot be undone.']);
      await h.svc.clearSessions({ scope: 'ended' });
      expect(h.boxes[1]!.message).toBe('Delete 3 ended sessions and their 1 Agent Read Log row? This cannot be undone.');
      h.tmp.db.prepare("DELETE FROM agent_sessions WHERE id IN ('b', 'c')").run();
      await h.svc.clearSessions({ scope: 'ended' });
      expect(h.boxes[2]!.message).toBe('Delete 1 ended session and its 1 Agent Read Log row? This cannot be undone.');
    });

    it('pushes the state once cleared, so counts follow', async () => {
      world();
      const before = h!.states.length;
      h!.answers.push(1);
      await h!.svc.clearSessions({ scope: 'ended' });
      expect(h!.states.length).toBeGreaterThan(before);
      h!.answers.push(0);
      const afterClear = h!.states.length;
      await h!.svc.clearSessions({ scope: 'ended' });
      expect(h!.states.length).toBe(afterClear);
    });
  });
});
