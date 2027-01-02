import { describe, it, expect, afterEach, vi } from 'vitest';
import type { EventEmitter } from 'node:events';
import net from 'node:net';
import { createAgentHarness, type AgentHarness } from '../helpers/agentHarness';
import { createReadFixture, docsIn, type ReadFixture } from '../helpers/agentFixture';
import { databasesInBoth } from '../helpers/mongo';
import {
  connectAgent,
  envelopeBody,
  handshakeLine,
  openSocket,
  readUntilClosed,
  textOf,
  type AgentConnection,
  type ConnectAgentOptions,
  type ElicitAnswer,
} from '../helpers/agentSocket';
import { MAX_MESSAGE_BYTES } from '../../electron/agent/AgentSession';
import { AGENT_TOOLS, SERVER_INSTRUCTIONS } from '../../electron/agent/tools';
import { NOT_OPEN_DECLINED_MESSAGE, notOpenAskedMessage } from '../../electron/agent/errorMap';

const MODERN = '2026-07-28';
const FORM = { elicitation: { form: {} } };
const CLOSED_ID = '2b1f6a3e-6f0e-4c1e-9b7a-0d6f7b5e9a11';

interface LogRow {
  tool: string;
  outcome: string;
  doc_count: number;
  bytes: number;
  client_name: string | null;
  client_version: string | null;
}

type JsonRpc = { id?: number; result?: Record<string, unknown>; error?: { code: number; message: string } };

/** A raw socket after the handshake, for requests the SDK client would never send in that shape. */
async function rawSession(socketPath: string, token: string) {
  const socket = await openSocket(socketPath);
  const replies = new Map<number, (m: JsonRpc) => void>();
  let buffer = '';
  socket.on('data', (c: Buffer) => {
    buffer += c.toString('utf8');
    for (let nl = buffer.indexOf('\n'); nl >= 0; nl = buffer.indexOf('\n')) {
      const message = JSON.parse(buffer.slice(0, nl)) as JsonRpc;
      buffer = buffer.slice(nl + 1);
      if (typeof message.id === 'number') replies.get(message.id)?.(message);
    }
  });
  socket.write(handshakeLine(token));
  return {
    socket,
    request(id: number, method: string, params: Record<string, unknown>): Promise<JsonRpc> {
      const reply = new Promise<JsonRpc>((resolve) => replies.set(id, resolve));
      socket.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      return reply;
    },
  };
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

describe('Agent Access on MCP 2026-07-28 (X29)', () => {
  let h: AgentHarness;
  const agents: AgentConnection[] = [];
  const sockets: net.Socket[] = [];

  afterEach(async () => {
    for (const a of agents.splice(0)) await a.close().catch(() => undefined);
    for (const s of sockets.splice(0)) s.destroy();
    await h?.cleanup();
  });

  async function start() {
    h = createAgentHarness();
    const added = h.svc.addToken('Claude Code');
    const socketPath = await h.enable();
    return { socketPath, token: added.token, tokenId: added.info.id };
  }

  async function agentFor(socketPath: string, token: string, options: ConnectAgentOptions = {}, clientInfo = { name: 'spec-client', version: '9.9' }) {
    const a = await connectAgent(socketPath, token, clientInfo, options);
    agents.push(a);
    return a;
  }

  const rows = () =>
    h.tmp.db
      .prepare('SELECT tool, outcome, doc_count, bytes, client_name, client_version FROM agent_read_log ORDER BY ts, rowid')
      .all() as LogRow[];

  /** An elicitation handler that records every question and gives one answer. */
  function answering(action: 'accept' | 'decline' | 'cancel', before?: () => void | Promise<void>) {
    const asked: string[] = [];
    const onElicit: ElicitAnswer = async (params) => {
      asked.push(params.message);
      await before?.();
      return { action };
    };
    return { asked, onElicit };
  }

  const findOn = (connectionId: string) => ({ name: 'find', arguments: { connectionId, database: 'd', collection: 'c' } });

  // X32 §7.1 — the card goes only to a client that says it draws one.
  it.each([false, true])('gives the card to a client that draws cards, and nobody else (modern: %s)', async (modern) => {
    const { socketPath, token } = await start();
    const extensions = { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } };
    const withCards = await agentFor(socketPath, token, { modern, capabilities: { extensions } });
    const without = await agentFor(socketPath, token, { modern });

    const carded = (await withCards.client.listTools()).tools;
    const plain = (await without.client.listTools()).tools;
    expect(carded.filter((t) => t._meta?.ui).map((t) => t.name).sort((x, y) => x.localeCompare(y))).toEqual(['open_in_latelier', 'propose_reference_rule', 'show_query']);
    expect(plain.some((t) => t._meta?.ui)).toBe(false);
    expect(carded.filter((t) => t.name !== 'open_in_latelier').map((t) => ({ ...t, _meta: undefined }))).toEqual(plain.map((t) => ({ ...t, _meta: undefined })));

    expect((await withCards.client.listResources()).resources).toEqual([]);
    const { contents } = await withCards.client.readResource({ uri: 'ui://latelier/open-card.html' });
    expect(contents).toHaveLength(1);
    expect(contents[0]).toMatchObject({ mimeType: 'text/html;profile=mcp-app' });
    await expect(withCards.client.readResource({ uri: 'ui://latelier/other.html' })).rejects.toThrow('Unknown resource');
    expect(rows()).toEqual([]);
  });

  // #1183 — a host may refuse the link's scheme, so the card's button asks the app itself.
  it.each([false, true])("shows the card's Proposal when its button calls, for a client that draws cards only (modern: %s)", async (modern) => {
    const { socketPath, token } = await start();
    const extensions = { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } };
    const withCards = await agentFor(socketPath, token, { modern, capabilities: { extensions } });
    const without = await agentFor(socketPath, token, { modern });
    const link = 'latelier://proposal/2b1f6a3e-6f0e-4c1e-9b7a-0d6f7b5e9a11';
    const click = { name: 'open_in_latelier', arguments: { link } };

    expect((await withCards.client.callTool(click)).isError).toBeFalsy();
    expect(h.openedLinks).toEqual([link]);

    const refused = await without.client.callTool(click);
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain('no tool has this name');
    expect(textOf(refused)).not.toContain('open_in_latelier');
    expect(h.openedLinks).toEqual([link]);
    expect(rows().map((r) => [r.tool, r.outcome])).toEqual([
      ['open_in_latelier', 'ok'],
      ['open_in_latelier', 'INVALID_INPUT'],
    ]);
  });

  describe('era negotiation', () => {
    it('answers server/discover with the instructions and the 2026-07-28 revision', async () => {
      const { socketPath, token } = await start();
      const raw = await rawSession(socketPath, token);
      sockets.push(raw.socket);
      const reply = await raw.request(1, 'server/discover', envelope());
      expect(reply.result?.instructions).toBe(SERVER_INSTRUCTIONS);
      expect(reply.result?.supportedVersions).toContain(MODERN);
    });

    it('lists the same tools, annotations included, in both eras', async () => {
      const { socketPath, token } = await start();
      const legacy = await agentFor(socketPath, token);
      const modern = await agentFor(socketPath, token, { modern: true });
      expect(modern.client.getNegotiatedProtocolVersion()).toBe(MODERN);
      expect(legacy.client.getNegotiatedProtocolVersion()).not.toBe(MODERN);
      const modernTools = (await modern.client.listTools()).tools;
      expect(modernTools).toHaveLength(23);
      expect(modernTools).toEqual((await legacy.client.listTools()).tools);
      expect(modern.client.getInstructions()).toBe(SERVER_INSTRUCTIONS);
      // X28 §4 and X31 §5.4: the three tools that write say so, in both eras; every other one reads only.
      expect(modernTools.find((t) => t.name === 'propose_reference_rule')!.annotations).toEqual({
        title: 'Propose Reference Rule',
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      });
      expect(modernTools.find((t) => t.name === 'submit_notes')!.annotations).toEqual({
        title: 'Submit Notes',
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      });
      expect(modernTools.find((t) => t.name === 'show_query')!.annotations).toEqual({
        title: 'Show Query',
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      });
      const writers = new Set(['propose_reference_rule', 'submit_notes', 'show_query']);
      for (const tool of modernTools.filter((t) => !writers.has(t.name))) {
        expect(tool.annotations, tool.name).toEqual({ title: tool.title, readOnlyHint: true, idempotentHint: true, openWorldHint: false });
      }
      // The same title on the tool and in its annotations: a client reads whichever its protocol version has.
      for (const tool of modernTools) expect(tool.title, tool.name).toMatch(/^[A-Z]/);
    });

    it('returns the same tool result in both eras', async () => {
      const { socketPath, token } = await start();
      h.addConnection(CLOSED_ID, 'prod', { shared: true });
      const legacy = await agentFor(socketPath, token);
      const modern = await agentFor(socketPath, token, { modern: true });
      const call = { name: 'list_connections', arguments: {} };
      const body = async (a: AgentConnection) => JSON.parse(envelopeBody(textOf(await a.client.callTool(call)))) as unknown;
      expect(await body(modern)).toEqual(await body(legacy));
    });

    it('keeps a discovery-only probe out of the Read Log, presence and every log line above debug', async () => {
      const { socketPath, token } = await start();
      const levels = ['info', 'warn', 'error'] as const;
      const before = levels.map((level) => vi.mocked(h.log[level]).mock.calls.length);
      const raw = await rawSession(socketPath, token);
      await raw.request(1, 'server/discover', envelope());
      const closed = new Promise<void>((resolve) => raw.socket.once('close', () => resolve()));
      raw.socket.end();
      await closed;
      await new Promise((r) => setTimeout(r, 50));
      expect(rows()).toHaveLength(0);
      expect(h.svc.sessionCount).toBe(0);
      expect(h.states.some((s) => s.sessionCount > 0)).toBe(false);
      expect(levels.map((level) => vi.mocked(h.log[level]).mock.calls.length)).toEqual(before);
    });

    it('counts a modern session in presence once it sends something other than discovery', async () => {
      const { socketPath, token } = await start();
      const modern = await agentFor(socketPath, token, { modern: true });
      await modern.client.listTools();
      expect(h.svc.sessionCount).toBe(1);
      expect(h.log.info).toHaveBeenCalledWith('agent', 'session opened', { agentName: 'Claude Code' });
    });
  });

  describe('oversized messages', () => {
    const oversized = () => `{"jsonrpc":"2.0","id":9,"method":"ping","params":{"pad":"${'x'.repeat(MAX_MESSAGE_BYTES)}"}}\n`;

    it('ends the socket on an oversized first message, before any era is chosen, and only that one', async () => {
      const { socketPath, token } = await start();
      const other = await agentFor(socketPath, token, { modern: true });
      const s = await openSocket(socketPath);
      sockets.push(s);
      const ended = readUntilClosed(s, 5_000);
      s.write(handshakeLine(token));
      s.write(oversized());
      expect(await ended).toBe('');
      expect(s.destroyed || s.readableEnded).toBe(true);
      expect((await other.client.listTools()).tools).toHaveLength(23);
    });

    it.each([
      ['modern', true],
      ['legacy', false],
    ])('ends a %s session on an oversized message once its era is pinned', async (_era, modern) => {
      const { socketPath, token } = await start();
      const a = await agentFor(socketPath, token, { modern });
      const other = await agentFor(socketPath, token, { modern: !modern });
      await a.client.listTools();
      a.socket.write(oversized());
      await a.closed;
      expect((await other.client.listTools()).tools).toHaveLength(23);
      expect(h.log.warn).toHaveBeenCalledWith('agent', 'Agent session closed: a message exceeded 1 MiB', { session: expect.any(String) });
      expect(h.log.warn).not.toHaveBeenCalledWith('agent', 'session transport error', expect.anything());
    });

    it('says so in the log for a first message too, and never logs the SDK\u2019s own text', async () => {
      const { socketPath, token } = await start();
      const s = await openSocket(socketPath);
      sockets.push(s);
      const ended = readUntilClosed(s, 5_000);
      s.write(handshakeLine(token));
      s.write(oversized());
      await ended;
      await vi.waitFor(() =>
        expect(h.log.warn).toHaveBeenCalledWith('agent', 'Agent session closed: a message exceeded 1 MiB', { session: expect.any(String) }),
      );
      expect(JSON.stringify((h.log.warn as unknown as { mock: { calls: unknown[] } }).mock.calls)).not.toContain('ReadBuffer');
    });
  });

  describe('client info in the Read Log', () => {
    it('reads it from each request envelope in the modern era, cut to 128 characters', async () => {
      const { socketPath, token } = await start();
      const modern = await agentFor(socketPath, token, { modern: true }, { name: 'n'.repeat(300), version: '2.0' });
      await modern.client.callTool({ name: 'list_connections', arguments: {} });
      expect(rows()).toEqual([expect.objectContaining({ client_name: 'n'.repeat(128), client_version: '2.0' })]);
    });

    it('reads it from initialize in the legacy era', async () => {
      const { socketPath, token } = await start();
      const legacy = await agentFor(socketPath, token, {}, { name: 'old-client', version: '1.5' });
      await legacy.client.callTool({ name: 'list_connections', arguments: {} });
      expect(rows()).toEqual([expect.objectContaining({ client_name: 'old-client', client_version: '1.5' })]);
    });

    it('records null when a modern request carries no client info', async () => {
      const { socketPath, token } = await start();
      const raw = await rawSession(socketPath, token);
      sockets.push(raw.socket);
      const reply = await raw.request(1, 'tools/call', { name: 'list_connections', arguments: {}, ...envelope() });
      expect(reply.error).toBeUndefined();
      expect(rows()).toEqual([expect.objectContaining({ client_name: null, client_version: null })]);
    });

    it('leaves a malformed client info envelope to the SDK, which refuses it before any tool runs', async () => {
      const { socketPath, token } = await start();
      const raw = await rawSession(socketPath, token);
      sockets.push(raw.socket);
      const reply = await raw.request(1, 'tools/call', {
        name: 'list_connections',
        arguments: {},
        ...envelope({ 'io.modelcontextprotocol/clientInfo': { name: 'ok', version: 7 } }),
      });
      expect(reply.error?.code).toBe(-32602);
      expect(rows()).toHaveLength(0);
    });
  });

  describe('pausing for a closed Connection', () => {
    it('raises one Connection request, waiting while the question is open and refused after a decline', async () => {
      const { socketPath, token } = await start();
      h.addConnection(CLOSED_ID, 'prod', { shared: true });
      const seen: Array<Array<{ lastOutcome: string; count: number }>> = [];
      const { onElicit } = answering('decline', () => {
        seen.push(h.svc.getState().connectionRequests);
      });
      const modern = await agentFor(socketPath, token, { modern: true, capabilities: FORM, onElicit });
      await modern.client.callTool(findOn(CLOSED_ID));
      expect(seen).toEqual([[expect.objectContaining({ connectionId: CLOSED_ID, connectionName: 'prod', lastOutcome: 'waiting', count: 1 })]]);
      expect(h.svc.getState().connectionRequests).toEqual([
        expect.objectContaining({ connectionId: CLOSED_ID, lastOutcome: 'refused', count: 1, lastTool: 'find' }),
      ]);
    });

    it('asks once, writes an INPUT_REQUIRED row first, and fails NOT_OPEN on decline', async () => {
      const { socketPath, token } = await start();
      h.addConnection(CLOSED_ID, 'prod', { shared: true });
      const { asked, onElicit } = answering('decline');
      const modern = await agentFor(socketPath, token, { modern: true, capabilities: FORM, onElicit });
      const result = await modern.client.callTool(findOn(CLOSED_ID));
      expect(result.isError).toBe(true);
      expect(textOf(result)).toBe(`NOT_OPEN: ${NOT_OPEN_DECLINED_MESSAGE}`);
      expect(asked).toEqual([`The Connection "prod" is closed. Open it in L'Atelier, then accept to continue.`]);
      expect(rows().map((r) => r.outcome)).toEqual(['INPUT_REQUIRED', 'NOT_OPEN']);
      expect(rows()[0]).toMatchObject({ tool: 'find', doc_count: 0, bytes: 0 });
      // One read, not two.
      expect(h.svc.sessionReadCount).toBe(1);
    });

    it('fails NOT_OPEN on cancel', async () => {
      const { socketPath, token } = await start();
      h.addConnection(CLOSED_ID, 'prod', { shared: true });
      const { asked, onElicit } = answering('cancel');
      const modern = await agentFor(socketPath, token, { modern: true, capabilities: FORM, onElicit });
      expect(textOf(await modern.client.callTool(findOn(CLOSED_ID)))).toBe(`NOT_OPEN: ${NOT_OPEN_DECLINED_MESSAGE}`);
      expect(asked).toHaveLength(1);
      expect(rows().map((r) => r.outcome)).toEqual(['INPUT_REQUIRED', 'NOT_OPEN']);
    });

    it('runs the gate again on accept and fails NOT_OPEN, without a second question, while the Connection is still closed', async () => {
      const { socketPath, token } = await start();
      h.addConnection(CLOSED_ID, 'prod', { shared: true });
      const { asked, onElicit } = answering('accept');
      const modern = await agentFor(socketPath, token, { modern: true, capabilities: FORM, onElicit });
      expect(textOf(await modern.client.callTool(findOn(CLOSED_ID)))).toBe(`NOT_OPEN: ${notOpenAskedMessage(CLOSED_ID)}`);
      expect(asked).toHaveLength(1);
      expect(rows().map((r) => r.outcome)).toEqual(['INPUT_REQUIRED', 'NOT_OPEN']);
    });

    it.each(['decline', 'cancel'] as const)('does not ask again in the session after the host answered %s', async (action) => {
      const { socketPath, token } = await start();
      h.addConnection(CLOSED_ID, 'prod', { shared: true });
      const { asked, onElicit } = answering(action);
      const modern = await agentFor(socketPath, token, { modern: true, capabilities: FORM, onElicit });
      await modern.client.callTool(findOn(CLOSED_ID));
      const second = await modern.client.callTool(findOn(CLOSED_ID));
      expect(textOf(second)).toBe(`NOT_OPEN: ${NOT_OPEN_DECLINED_MESSAGE}`);
      expect(asked).toHaveLength(1);
      expect(rows().map((r) => r.outcome)).toEqual(['INPUT_REQUIRED', 'NOT_OPEN', 'NOT_OPEN']);
      // The request stays on screen and keeps counting: the user answered the Agent, not the app.
      expect(h.svc.getState().connectionRequests).toEqual([
        expect.objectContaining({ connectionId: CLOSED_ID, lastOutcome: 'refused', count: 2 }),
      ]);
    });

    it('does not ask about a pair the user dismissed in the app, and tells the Agent not to retry', async () => {
      const { socketPath, token } = await start();
      h.addConnection(CLOSED_ID, 'prod', { shared: true });
      const { asked, onElicit } = answering('accept');
      const modern = await agentFor(socketPath, token, { modern: true, capabilities: FORM, onElicit });
      await modern.client.callTool(findOn(CLOSED_ID));
      const [request] = h.svc.getState().connectionRequests;
      h.svc.dismissRequest(request!.sessionId, CLOSED_ID);
      const second = await modern.client.callTool(findOn(CLOSED_ID));
      expect(textOf(second)).toBe(`NOT_OPEN: ${NOT_OPEN_DECLINED_MESSAGE}`);
      expect(asked).toHaveLength(1);
      expect(rows().map((r) => r.outcome)).toEqual(['INPUT_REQUIRED', 'NOT_OPEN', 'NOT_OPEN']);
    });

    it('asks again after the user opened the Connection and closed it, once the host had declined', async () => {
      const { socketPath, token } = await start();
      h.addConnection(CLOSED_ID, 'prod', { shared: true });
      const { asked, onElicit } = answering('decline');
      const modern = await agentFor(socketPath, token, { modern: true, capabilities: FORM, onElicit });
      await modern.client.callTool(findOn(CLOSED_ID));
      // Quiet while nothing opened in between.
      await modern.client.callTool(findOn(CLOSED_ID));
      expect(asked).toHaveLength(1);
      // The user opens the Connection, then closes it again.
      (h.pool as unknown as EventEmitter).emit('status', { id: CLOSED_ID, status: 'connected' });
      (h.pool as unknown as EventEmitter).emit('status', { id: CLOSED_ID, status: 'disconnected' });
      const third = await modern.client.callTool(findOn(CLOSED_ID));
      expect(textOf(third)).toBe(`NOT_OPEN: ${NOT_OPEN_DECLINED_MESSAGE}`);
      expect(asked).toHaveLength(2);
    });

    it('tells an accepted retry the Connection is still opening while its status is connecting', async () => {
      const { socketPath, token } = await start();
      h.addConnection(CLOSED_ID, 'prod', { shared: true });
      const { onElicit } = answering('accept', () => void h.statuses.set(CLOSED_ID, 'connecting'));
      const modern = await agentFor(socketPath, token, { modern: true, capabilities: FORM, onElicit });
      const result = await modern.client.callTool(findOn(CLOSED_ID));
      expect(result.isError).toBe(true);
      expect(textOf(result)).toBe('NOT_OPEN: This Connection is still opening. Call the tool again in a few seconds.');
    });

    it('asks a client that declares a bare elicitation capability', async () => {
      const { socketPath, token } = await start();
      h.addConnection(CLOSED_ID, 'prod', { shared: true });
      const { asked, onElicit } = answering('decline');
      const modern = await agentFor(socketPath, token, { modern: true, capabilities: { elicitation: {} }, onElicit });
      await modern.client.callTool(findOn(CLOSED_ID));
      expect(asked).toHaveLength(1);
    });

    it('cuts a long Connection name to 256 characters and puts nothing else in the question', async () => {
      const { socketPath, token } = await start();
      const name = 'p'.repeat(300);
      h.addConnection(CLOSED_ID, name, { shared: true });
      const { asked, onElicit } = answering('decline');
      const modern = await agentFor(socketPath, token, { modern: true, capabilities: FORM, onElicit });
      await modern.client.callTool({ name: 'find', arguments: { connectionId: CLOSED_ID, database: 'secret_db', collection: 'secret_coll' } });
      expect(asked).toEqual([`The Connection "${'p'.repeat(256)}" is closed. Open it in L'Atelier, then accept to continue.`]);
    });

    it('opens no agent client and leaves no client behind for an asking round', async () => {
      const { socketPath, token } = await start();
      h.addConnection(CLOSED_ID, 'prod', { shared: true });
      const open = vi.spyOn(h.pool, 'openAgentClient');
      const { onElicit } = answering('decline');
      const modern = await agentFor(socketPath, token, { modern: true, capabilities: FORM, onElicit });
      await modern.client.callTool(findOn(CLOSED_ID));
      expect(open).not.toHaveBeenCalled();
    });

    it('refuses the retry when the token is revoked between rounds', async () => {
      const { socketPath, token, tokenId } = await start();
      h.addConnection(CLOSED_ID, 'prod', { shared: true });
      const { onElicit } = answering('accept', () => h.svc.revokeToken(tokenId));
      const modern = await agentFor(socketPath, token, { modern: true, capabilities: FORM, onElicit });
      const outcome = await modern.client.callTool(findOn(CLOSED_ID)).then(
        (result) => textOf(result),
        (err: unknown) => (err instanceof Error ? err.name : 'rejected'),
      );
      expect(outcome).not.toMatch(/^Returned|untrusted-data/);
      await modern.closed;
      expect(rows().map((r) => r.outcome)).not.toContain('ok');
      expect(rows().filter((r) => r.outcome === 'INPUT_REQUIRED')).toHaveLength(1);
    });

    it.each<[string, ConnectAgentOptions]>([
      ['a modern client without elicitation', { modern: true }],
      ['a legacy client, even one that declares form elicitation', { capabilities: FORM }],
    ])('never asks %s', async (_label, options) => {
      const { socketPath, token } = await start();
      h.addConnection(CLOSED_ID, 'prod', { shared: true });
      const { asked, onElicit } = answering('accept');
      const a = await agentFor(socketPath, token, { ...options, ...(options.capabilities ? { onElicit } : {}) });
      const result = await a.client.callTool(findOn(CLOSED_ID));
      expect(textOf(result)).toMatch(/^NOT_OPEN: /);
      expect(asked).toHaveLength(0);
      expect(rows().map((r) => r.outcome)).toEqual(['NOT_OPEN']);
    });

    it.each<[string, Record<string, unknown>, 'url' | 'form']>([
      ['URL elicitation only', { url: {} }, 'url'],
      ['both modes', { form: {}, url: {} }, 'url'],
      ['form only', { form: {} }, 'form'],
    ])("asks a modern client with %s, by the Connection's link when it takes a URL (X32 §8)", async (_label, elicitation, mode) => {
      const { socketPath, token } = await start();
      h.addConnection(CLOSED_ID, 'prod', { shared: true });
      const seen: unknown[] = [];
      const onElicit: ElicitAnswer = async (params) => {
        seen.push(params);
        return { action: 'accept' };
      };
      const modern = await agentFor(socketPath, token, { modern: true, capabilities: { elicitation }, onElicit });
      // Accepting a link only means the user followed it: the retry reads the Connection's real state.
      expect(textOf(await modern.client.callTool(findOn(CLOSED_ID)))).toBe(`NOT_OPEN: ${notOpenAskedMessage(CLOSED_ID)}`);
      const formMessage = `The Connection "prod" is closed. Open it in L'Atelier, then accept to continue.`;
      const urlMessage = `The Connection "prod" is closed. Follow the link to see it in L'Atelier, open it there, then accept to continue.`;
      expect(seen).toEqual([
        mode === 'url'
          ? expect.objectContaining({ mode: 'url', message: urlMessage, url: `latelier://connection/${CLOSED_ID}` })
          : expect.objectContaining({ message: formMessage, requestedSchema: expect.anything() }),
      ]);
      if (mode === 'form') expect(seen[0]).not.toHaveProperty('url');
      expect(rows().map((r) => r.outcome)).toEqual(['INPUT_REQUIRED', 'NOT_OPEN']);
    });

    it('never asks about a Connection that is not shared', async () => {
      const { socketPath, token } = await start();
      h.addConnection(CLOSED_ID, 'prod', { shared: false });
      const { asked, onElicit } = answering('accept');
      const modern = await agentFor(socketPath, token, { modern: true, capabilities: FORM, onElicit });
      expect(textOf(await modern.client.callTool(findOn(CLOSED_ID)))).toMatch(/^NOT_SHARED: /);
      expect(asked).toHaveLength(0);
    });

    it('never asks on list_connections, which names no Connection', async () => {
      const { socketPath, token } = await start();
      h.addConnection(CLOSED_ID, 'prod', { shared: true });
      const { asked, onElicit } = answering('decline');
      const modern = await agentFor(socketPath, token, { modern: true, capabilities: FORM, onElicit });
      const result = await modern.client.callTool({ name: 'list_connections', arguments: {} });
      expect(result.isError).toBeFalsy();
      expect(asked).toHaveLength(0);
      expect(rows().map((r) => r.outcome)).toEqual(['ok']);
    });
  });
});

describe('X29 pause on a real Connection', () => {
  let f: ReadFixture;

  afterEach(async () => {
    await f?.cleanup();
  });

  it('returns documents when the user opens the Connection between the rounds', async () => {
    f = await createReadFixture({ connect: false });
    await f.db.collection('orders').insertMany([{ _id: 1, n: 1 }, { _id: 2, n: 2 }] as never);
    const asked: string[] = [];
    const modern = await connectAgent(f.socketPath, f.token, { name: 'modern', version: '1' }, {
      modern: true,
      capabilities: FORM,
      onElicit: async (params) => {
        asked.push(params.message);
        await f.m.pool.connect(f.connectionId);
        return { action: 'accept' };
      },
    });
    try {
      const result = await modern.client.callTool({ name: 'find', arguments: f.on('orders') });
      expect(result.isError).toBeFalsy();
      expect(docsIn(result)).toEqual([{ _id: 1, n: 1 }, { _id: 2, n: 2 }]);
      expect(asked).toHaveLength(1);
      expect(f.rows().map((r) => r.outcome)).toEqual(['INPUT_REQUIRED', 'ok']);
      expect(f.h.svc.sessionReadCount).toBe(1);
    } finally {
      await modern.close();
    }
  });

  it('gives a 2026-07-28 client the same result as a 2025-era client for every tool', async () => {
    f = await createReadFixture();
    await f.db.collection('orders').insertMany([{ _id: 1, n: 1, g: 'a' }, { _id: 2, n: 2, g: 'b' }] as never);
    await f.db.collection('orders').createIndex({ n: 1 });
    const modern = await connectAgent(f.socketPath, f.token, { name: 'modern', version: '1' }, { modern: true });
    const on = f.on('orders');
    const calls: Array<[string, Record<string, unknown>]> = [
      ['list_connections', {}],
      ['describe_database', { connectionId: f.connectionId, database: f.dbName }],
      ['describe_collection', on],
      ['search_catalog', { connectionId: f.connectionId, query: 'orders', database: f.dbName }],
      ['list_databases', { connectionId: f.connectionId }],
      ['list_collections', { connectionId: f.connectionId, database: f.dbName }],
      ['list_indexes', on],
      ['collection_schema', on],
      ['find', { ...on, sort: { n: 1 } }],
      ['count', on],
      ['aggregate', { ...on, pipeline: [{ $sort: { n: 1 } }] }],
      ['explain_find', on],
      ['explain_aggregate', { ...on, pipeline: [{ $match: { n: 1 } }] }],
      ['list_references', { connectionId: f.connectionId }],
      ['suggest_references', on],
      // The same token in both eras: the second call is a repeat and answers the same id (X28 §4.1 step 6).
      ['propose_reference_rule', { connectionId: f.connectionId, sourceDb: f.dbName, sourceCollection: 'orders', sourceField: 'g', targetDb: f.dbName, targetCollection: 'groups', reason: 'g names a group' }],
      // The same token in both eras: the second call replaces the line it filed and answers the same Note Proposal.
      ['submit_notes', { ...on, notes: [{ field: 'g', text: 'The group the order belongs to.' }] }],
      // Each era is its own session, so each files its own Query request: only the request id and the session link differ.
      ['show_query', { ...on, kind: 'find', filter: { n: 1 } }],
      ['distinct', { ...on, field: 'g' }],
      ['server_info', { connectionId: f.connectionId }],
      ['collection_stats', on],
    ];
    // The first line carries the duration, the envelope tag is random per call, explain output carries the server's own timings, and storage sizes move as the server checkpoints. None is the era's doing.
    const stable = (result: { content?: unknown; isError?: boolean }) => ({
      isError: result.isError === true,
      text: textOf(result).split('\n').slice(1).join('\n').replaceAll(/untrusted-data-[0-9a-f]{32}/g, 'untrusted-data-TAG').replace(/"requestId":"[0-9a-f-]{36}"/g, '"requestId":"ID"').replace(/latelier:\/\/session\/[0-9a-f-]{36}/g, 'latelier://session/ID').replace(/"(executionTimeMillis\w*|optimizationTimeMillis|millis|works|advanced|needTime|saveState|restoreState)":\s*\d+/g, '"$1":0').replace(/"(storageSize|totalIndexSize)":\s*\d+/g, '"$1":0').replace(/"indexSizes":\{[^}]*\}/g, '"indexSizes":{}'),
    });
    // Other integration files create and drop databases on the same server
    // between the two calls, so for the two tools that list databases keep
    // only the names both answers carry. The fixture's own must be one of them.
    const listsDatabases = new Set(['list_connections', 'list_databases']);
    const databasesOf = (name: string, parsed: unknown): string[] =>
      name === 'list_databases'
        ? (parsed as string[])
        : (parsed as { connections: Array<{ databases?: string[] | null }> }).connections[0]!.databases ?? [];
    const keepOnly = (name: string, parsed: unknown, keep: Set<string>): unknown => {
      if (name === 'list_databases') return (parsed as string[]).filter((db) => keep.has(db));
      const listed = parsed as { connections: Array<{ databases?: string[] | null }> };
      return { ...listed, connections: listed.connections.map((c) => ({ ...c, databases: c.databases?.filter((db) => keep.has(db)) ?? null })) };
    };
    try {
      expect(calls).toHaveLength(21);
      for (const [name, args] of calls) {
        const legacyRaw = await f.call(name, args);
        const currentRaw = await modern.client.callTool({ name, arguments: args });
        let legacy = stable(legacyRaw);
        let current = stable(currentRaw);
        expect(legacy.isError, name).toBe(false);
        if (listsDatabases.has(name)) {
          const [legacyBody, currentBody] = [envelopeBody(textOf(legacyRaw)), envelopeBody(textOf(currentRaw))];
          const [legacyParsed, currentParsed] = [JSON.parse(legacyBody) as unknown, JSON.parse(currentBody) as unknown];
          const both = databasesInBoth(databasesOf(name, legacyParsed), databasesOf(name, currentParsed), f.dbName);
          // A function, not a string: a replacement string would expand any `$` pattern in a name.
          legacy = { ...legacy, text: legacy.text.replace(legacyBody, () => JSON.stringify(keepOnly(name, legacyParsed, both))) };
          current = { ...current, text: current.text.replace(currentBody, () => JSON.stringify(keepOnly(name, currentParsed, both))) };
          // The count line outside the envelope counts the unfiltered answer, so it drifts with the same race.
          const kept = (body: unknown) => databasesOf(name, keepOnly(name, body, both)).length;
          legacy = { ...legacy, text: legacy.text.replace(/Returned \d+ databases?\./, `Returned ${kept(legacyParsed)} databases.`) };
          current = { ...current, text: current.text.replace(/Returned \d+ databases?\./, `Returned ${kept(currentParsed)} databases.`) };
        }
        expect(current, name).toEqual(legacy);
      }
      // get_proposal needs the id the proposal call returned.
      const proposalId = f.h.proposals.list({ limit: 1 })[0]!.id;
      calls.push(['get_proposal', { proposalId }]);
      const legacy = stable(await f.call('get_proposal', { proposalId }));
      expect(legacy).toEqual({ isError: false, text: JSON.stringify({ proposalId, status: 'pending' }) });
      expect(stable(await modern.client.callTool({ name: 'get_proposal', arguments: { proposalId } }))).toEqual(legacy);
      // list_proposals reads the same Proposal back, in either era.
      calls.push(['list_proposals', {}]);
      const listedLegacy = stable(await f.call('list_proposals', {}));
      expect(listedLegacy.isError).toBe(false);
      expect(listedLegacy.text).toContain(proposalId);
      expect(stable(await modern.client.callTool({ name: 'list_proposals', arguments: {} }))).toEqual(listedLegacy);
      expect(calls.map(([name]) => name)).toEqual(AGENT_TOOLS.filter((t) => !t.cardOnly).map((t) => t.name));
    } finally {
      await modern.close();
    }
  });

  it('lets a legacy client on the same socket server see the same NOT_OPEN it always did', async () => {
    f = await createReadFixture({ connect: false });
    const result = await f.call('find', f.on('orders'));
    expect(textOf(result)).toMatch(/^NOT_OPEN: /);
    expect(f.rows().map((r) => r.outcome)).toEqual(['NOT_OPEN']);
  });
});

