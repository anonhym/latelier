import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { EventEmitter } from 'node:events';
import { createAgentHarness, type AgentHarness } from '../helpers/agentHarness';
import { connectAgent, textOf, type AgentConnection } from '../helpers/agentSocket';
import { createRouter } from '../../electron/ipc/router';
import { registerAgentAccessChannels } from '../../electron/ipc/handlers/agentAccess';
import { IPC_CHANNELS } from '../../shared/ipc';
import { createIpcShim } from '../helpers/ipcShim';
import { MAX_OPEN_QUERY_REQUESTS } from '../../electron/agent/agentLimits';

interface ToolResult {
  content?: unknown;
  isError?: boolean;
}

describe('show_query (X28 §4.4, X30 §20)', () => {
  let h: AgentHarness;
  let conn: string;
  let a: AgentConnection;
  let b: AgentConnection;
  const open: AgentConnection[] = [];

  beforeEach(async () => {
    h = createAgentHarness();
    conn = randomUUID();
    h.addConnection(conn, 'prod', { shared: true, status: 'connected' });
    const ta = h.svc.addToken('laptop-claude');
    const tb = h.svc.addToken('ci-agent');
    const socketPath = await h.enable();
    a = await connectAgent(socketPath, ta.token, { name: 'claude-code', version: '1.0' });
    b = await connectAgent(socketPath, tb.token, { name: 'cursor', version: '2.0' });
    open.push(a, b);
  });

  afterEach(async () => {
    for (const c of open.splice(0)) await c.close().catch(() => undefined);
    await h.cleanup();
  });

  const target = (over: Record<string, unknown> = {}) => ({ connectionId: conn, database: 'shop', collection: 'orders', ...over });
  const show = (agent: AgentConnection, args: Record<string, unknown>) =>
    agent.client.callTool({ name: 'show_query', arguments: target(args) }) as Promise<ToolResult>;
  const find = (agent: AgentConnection, over: Record<string, unknown> = {}) => show(agent, { kind: 'find', filter: { status: 'open' }, ...over });
  const codeOf = (r: ToolResult) => textOf(r).split(':')[0];
  // The first line is the app's meta line; the second is the trusted note; the envelope follows.
  const bodyOf = (r: ToolResult) => {
    const text = textOf(r);
    const m = /<untrusted-data-[0-9a-f]+>\n([\s\S]*)\n<\/untrusted-data-/.exec(text);
    expect(m, text).not.toBeNull();
    return JSON.parse(m![1]!) as { requestId: string; kind: string; database: string; collection: string };
  };
  const rows = () =>
    h.tmp.db.prepare("SELECT outcome, doc_count, database, collection FROM agent_read_log WHERE tool = 'show_query' ORDER BY ts, rowid").all() as Array<{
      outcome: string;
      doc_count: number;
      database: string | null;
      collection: string | null;
    }>;

  it('files a request, runs nothing, and writes a row with no documents', async () => {
    const opens = vi.spyOn(h.pool, 'openAgentClient');
    const r = await find(a, { reason: 'Orders still open' });
    expect(r.isError).toBeFalsy();
    const text = textOf(r);
    expect(text.split('\n')[1]).toBe('Filed: the user sees a request to look at this find on the collection below in L\'Atelier. Nothing ran.');
    // The session page lists the request; the link sits outside the envelope and holds the app's own id only (X32 §7).
    expect(text.split('\n')[2]).toBe(`Open the session in L'Atelier: latelier://session/${h.svc.liveSessions()[0]!.id}`);
    expect(text.indexOf('latelier://')).toBeLessThan(text.indexOf('<untrusted-data-'));
    const body = bodyOf(r);
    expect(body).toEqual({ requestId: expect.any(String), kind: 'find', database: 'shop', collection: 'orders' });
    expect(opens).not.toHaveBeenCalled();
    expect(rows()).toEqual([{ outcome: 'ok', doc_count: 0, database: 'shop', collection: 'orders' }]);
    const [held] = h.svc.getState().queryRequests;
    expect(held).toMatchObject({
      id: body.requestId,
      tokenName: 'laptop-claude',
      clientName: 'claude-code',
      connectionId: conn,
      connectionName: 'prod',
      database: 'shop',
      collection: 'orders',
      kind: 'find',
      reason: 'Orders still open',
    });
    // Filing pushes the state, and what the renderer is pushed carries no query.
    const pushed = h.states.at(-1)!.queryRequests;
    expect(pushed.map((q) => q.id)).toEqual([body.requestId]);
    expect(JSON.stringify(pushed)).not.toContain('status');
  });

  it('words the note for an aggregation', async () => {
    const r = await show(a, { kind: 'aggregate', pipeline: [{ $match: { status: 'open' } }] });
    expect(textOf(r).split('\n')[1]).toBe('Filed: the user sees a request to look at this aggregation on the collection below in L\'Atelier. Nothing ran.');
    expect(bodyOf(r).kind).toBe('aggregate');
  });

  it('files on a shared Connection that is not open, without a Connection request', async () => {
    h.statuses.set(conn, 'disconnected');
    const r = await find(a);
    expect(r.isError).toBeFalsy();
    expect(h.svc.openConnectionRequests()).toEqual([]);
    expect(h.svc.openQueryRequests()).toHaveLength(1);
  });

  it('refuses a Connection that is not shared, and one that does not exist', async () => {
    const other = randomUUID();
    h.addConnection(other, 'staging', { shared: false, status: 'connected' });
    expect(codeOf(await find(a, { connectionId: other }))).toBe('NOT_SHARED');
    expect(codeOf(await find(a, { connectionId: randomUUID() }))).toBe('NOT_SHARED');
    expect(h.svc.openQueryRequests()).toEqual([]);
  });

  it('refuses fields that do not fit the kind', async () => {
    expect(codeOf(await show(a, { kind: 'aggregate' }))).toBe('INVALID_INPUT');
    expect(codeOf(await show(a, { kind: 'aggregate', pipeline: [], filter: {} }))).toBe('INVALID_INPUT');
    expect(codeOf(await show(a, { kind: 'find', pipeline: [] }))).toBe('INVALID_INPUT');
    expect(h.svc.openQueryRequests()).toEqual([]);
  });

  it('applies the read tools’ guards to what it shows', async () => {
    expect(codeOf(await find(a, { database: 'admin' }))).toBe('NAMESPACE_DENIED');
    expect(codeOf(await find(a, { collection: 'system.users' }))).toBe('NAMESPACE_DENIED');
    expect(codeOf(await find(a, { filter: { $where: 'true' } }))).toBe('JS_NOT_ALLOWED');
    expect(codeOf(await show(a, { kind: 'aggregate', pipeline: [{ $out: 'x' }] }))).toBe('STAGE_NOT_ALLOWED');
    expect(h.svc.openQueryRequests()).toEqual([]);
  });

  it('refuses Extended JSON that Open as query could not read, before filing anything', async () => {
    expect(codeOf(await find(a, { filter: { _id: { $oid: 'zz' } } }))).toBe('INVALID_INPUT');
    expect(codeOf(await find(a, { filter: { $oid: '507f1f77bcf86cd799439011' } }))).toBe('INVALID_INPUT');
    expect(codeOf(await find(a, { filter: {}, projection: { n: { $numberLong: 'abc' } } }))).toBe('INVALID_INPUT');
    expect(codeOf(await find(a, { filter: {}, sort: { $date: '2024-01-02T00:00:00Z' } }))).toBe('INVALID_INPUT');
    expect(codeOf(await show(a, { kind: 'aggregate', pipeline: [{ $match: { _id: { $oid: 'zz' } } }] }))).toBe('INVALID_INPUT');
    expect(h.svc.openQueryRequests()).toEqual([]);
    // A well-formed sentinel inside a field still files.
    expect((await find(a, { filter: { _id: { $oid: '507f1f77bcf86cd799439011' } } })).isError).toBeFalsy();
  });

  it('refuses control characters in names and the reason, but keeps a reason’s line breaks and tabs', async () => {
    expect(codeOf(await find(a, { collection: 'ord\u202Eers' }))).toBe('INVALID_INPUT');
    expect(codeOf(await find(a, { reason: 'look\u0007' }))).toBe('INVALID_INPUT');
    const r = await find(a, { reason: 'line one\n\tline two' });
    expect(r.isError).toBeFalsy();
    expect(h.svc.openQueryRequests()[0]!.reason).toBe('line one\n\tline two');
  });

  it('answers the same query with the same request, and lets another session file its own', async () => {
    const first = bodyOf(await find(a, { reason: 'one' })).requestId;
    expect(bodyOf(await find(a, { reason: 'two' })).requestId).toBe(first);
    const fromB = bodyOf(await find(b)).requestId;
    expect(fromB).not.toBe(first);
    expect(h.svc.openQueryRequests().map((q) => q.id)).toEqual([first, fromB]);
  });

  it(`refuses the request past ${MAX_OPEN_QUERY_REQUESTS} open in a session with QUERY_LIMIT`, async () => {
    for (let i = 1; i <= MAX_OPEN_QUERY_REQUESTS; i++) expect((await find(a, { skip: i })).isError).toBeFalsy();
    const r = await find(a, { skip: 99 });
    expect(textOf(r)).toBe(`QUERY_LIMIT: This session already has ${MAX_OPEN_QUERY_REQUESTS} queries waiting for the user. Wait until the user opens or declines some of them.`);
    expect(rows().at(-1)!.outcome).toBe('QUERY_LIMIT');
  });

  it('refuses a declined query with QUERY_DECLINED, and files it from another Agent', async () => {
    const id = bodyOf(await find(a)).requestId;
    expect(h.svc.declineQueryRequest(id)).toEqual({ ok: true });
    expect(h.states.at(-1)!.queryRequests).toEqual([]);
    const r = await find(a, { reason: 'please' });
    expect(textOf(r)).toBe('QUERY_DECLINED: The user declined to look at this query, and it stays declined until L\'Atelier restarts. Do not show it again.');
    expect(rows().at(-1)!.outcome).toBe('QUERY_DECLINED');
    expect((await find(b)).isError).toBeFalsy();
  });

  it('hands back the query on open, once, and NOT_FOUND after', async () => {
    const id = bodyOf(await find(a, { sort: { at: -1 }, limit: 20 })).requestId;
    const pushes = h.states.length;
    expect(h.svc.openQueryRequest(id)).toEqual({
      kind: 'find',
      connectionId: conn,
      database: 'shop',
      collection: 'orders',
      request: '{"filter":{"status":"open"},"sort":{"at":-1},"limit":20}',
    });
    // Opening pushes the state, so every surface drops the request at once.
    expect(h.states.length).toBeGreaterThan(pushes);
    expect(h.states.at(-1)!.queryRequests).toEqual([]);
    expect(() => h.svc.openQueryRequest(id)).toThrow('This query is no longer waiting.');
    // Opening does not decline; shown again at once, even with another limit, nothing new is filed.
    const again = await find(a, { sort: { at: -1 }, limit: 5 });
    expect(again.isError).toBeFalsy();
    expect(textOf(again).split('\n')[1]).toBe('The user opened this query a few minutes ago. Nothing new was filed, and nothing ran.');
    expect(bodyOf(again).requestId).toBe(id);
    expect(h.svc.openQueryRequests()).toEqual([]);
  });

  it('reads the query without taking the request when asked to keep it', async () => {
    const id = bodyOf(await find(a)).requestId;
    const pushes = h.states.length;
    expect(h.svc.openQueryRequest(id, true)).toMatchObject({ kind: 'find', collection: 'orders' });
    expect(h.svc.openQueryRequests().map((q) => q.id)).toEqual([id]);
    expect(h.states.length).toBe(pushes);
    expect(h.svc.openQueryRequest(id)).toMatchObject({ kind: 'find' });
    expect(h.svc.openQueryRequests()).toEqual([]);
  });

  it('drops a session’s requests when the session ends', async () => {
    await find(a);
    await find(b);
    await a.close();
    await vi.waitFor(() => expect(h.svc.openQueryRequests().map((q) => q.tokenName)).toEqual(['ci-agent']));
  });

  it('drops the requests on a Connection when it is unshared', async () => {
    await find(a);
    h.svc.setShared(conn, false);
    expect(h.svc.openQueryRequests()).toEqual([]);
  });

  it('drops the requests on a Connection when an edit points it elsewhere or it is deleted', async () => {
    await find(a);
    (h.pool as unknown as EventEmitter).emit('connection-identity-changed', conn);
    expect(h.svc.openQueryRequests()).toEqual([]);
  });

  it('clears a token’s open requests when it is revoked or regenerated, and every one when Access goes off', async () => {
    const tokenOf = (name: string) => h.svc.listTokens().find((t) => t.name === name)!.id;
    await find(a);
    await find(b);
    h.svc.regenerateToken(tokenOf('laptop-claude'));
    await vi.waitFor(() => expect(h.svc.openQueryRequests().map((q) => q.tokenName)).toEqual(['ci-agent']));
    h.svc.revokeToken(tokenOf('ci-agent'));
    await vi.waitFor(() => expect(h.svc.openQueryRequests()).toEqual([]));
  });

  it('clears every open request when Agent Access goes off', async () => {
    await find(a);
    await find(b);
    await h.disable();
    expect(h.svc.openQueryRequests()).toEqual([]);
  });

  it('shows a renamed Agent’s new name on its requests', async () => {
    await find(a);
    const tokenId = h.svc.listTokens().find((t) => t.name === 'laptop-claude')!.id;
    h.svc.renameToken(tokenId, 'desk-claude');
    expect(h.svc.openQueryRequests()[0]!.tokenName).toBe('desk-claude');
  });

  it('answers Open and Decline over IPC, validating the id', async () => {
    const shim = createIpcShim();
    registerAgentAccessChannels(createRouter(shim.ipcMain, () => true), h.svc);
    const id = bodyOf(await find(a)).requestId;
    const invoke = (channel: string, input: unknown) => shim.invoke(channel, input);
    expect(await invoke(IPC_CHANNELS.agentAccessOpenQueryRequest, { id: 'not-a-uuid' })).toMatchObject({ ok: false, error: { code: 'VALIDATION' } });
    expect(await invoke(IPC_CHANNELS.agentAccessOpenQueryRequest, { id, keep: 'yes' })).toMatchObject({ ok: false, error: { code: 'VALIDATION' } });
    expect(await invoke(IPC_CHANNELS.agentAccessOpenQueryRequest, { id, keep: true })).toMatchObject({ ok: true, data: { kind: 'find' } });
    expect(h.svc.openQueryRequests().map((q) => q.id)).toContain(id);
    expect(await invoke(IPC_CHANNELS.agentAccessOpenQueryRequest, { id })).toMatchObject({ ok: true, data: { kind: 'find', connectionId: conn } });
    expect(await invoke(IPC_CHANNELS.agentAccessOpenQueryRequest, { id })).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    const second = bodyOf(await find(a, { limit: 5 })).requestId;
    expect(await invoke(IPC_CHANNELS.agentAccessDeclineQueryRequest, { id: second, extra: 1 })).toMatchObject({ ok: false, error: { code: 'VALIDATION' } });
    expect(await invoke(IPC_CHANNELS.agentAccessDeclineQueryRequest, { id: second })).toEqual({ ok: true, data: { ok: true } });
    expect(h.svc.openQueryRequests()).toEqual([]);
  });
});
