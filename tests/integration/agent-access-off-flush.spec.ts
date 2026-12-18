import { afterEach, describe, expect, it, vi } from 'vitest';
import net from 'node:net';
import { createReadFixture, type ReadFixture } from '../helpers/agentFixture';
import { AgentSession } from '../../electron/agent/AgentSession';
import { CLOSE_GRACE_MS } from '../../electron/agent/AgentServer';
import { handshakeLine, openSocket } from '../helpers/agentSocket';

const MODERN = '2026-07-28';
const ROUNDS = 50;

type Seen = 'reply' | 'end' | 'close';

/** A raw 2026-07-28 session that notes the order in which the reply, the FIN and the close reach the client. */
async function observedCall(socketPath: string, token: string, params: Record<string, unknown>) {
  const socket: net.Socket = await openSocket(socketPath);
  const order: Seen[] = [];
  let replyText: string | null = null;
  let buffer = '';
  socket.on('data', (chunk: Buffer) => {
    buffer += chunk.toString('utf8');
    for (let nl = buffer.indexOf('\n'); nl >= 0; nl = buffer.indexOf('\n')) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      const message = JSON.parse(line) as { id?: number; result?: { content?: Array<{ text?: string }> } };
      if (message.id === 1) {
        replyText = message.result?.content?.[0]?.text ?? '';
        order.push('reply');
      }
    }
  });
  socket.on('end', () => order.push('end'));
  socket.on('error', () => undefined);
  const closed = new Promise<void>((resolve) => {
    socket.once('close', () => {
      order.push('close');
      resolve();
    });
  });
  socket.write(handshakeLine(token));
  const envelope = {
    _meta: { 'io.modelcontextprotocol/protocolVersion': MODERN, 'io.modelcontextprotocol/clientCapabilities': {} },
  };
  socket.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { ...params, ...envelope } })}\n`);
  return { socket, order, closed, replyText: () => replyText };
}

describe('switching Agent Access off with a call in flight', () => {
  let f: ReadFixture;

  afterEach(async () => {
    vi.restoreAllMocks();
    f?.m.hold.release();
    await f?.cleanup();
  });

  it(`sends the call its ACCESS_OFF answer before the socket closes, ${ROUNDS} times`, async () => {
    f = await createReadFixture();
    await f.db.collection('orders').insertMany([{ _id: 1 }, { _id: 2 }] as never);
    for (let round = 0; round < ROUNDS; round += 1) {
      f.m.hold.arm('after');
      const seen = await observedCall(f.socketPath, f.token, { name: 'find', arguments: { ...f.on('orders'), limit: 1 } });
      await f.m.hold.waitEntered(1);
      // Released from inside the drain, so the call is certainly still in flight when it starts.
      const drain = AgentSession.prototype.drain;
      vi.spyOn(AgentSession.prototype, 'drain').mockImplementation(function (this: AgentSession, ...args) {
        f.m.hold.release();
        return drain.apply(this, args);
      });
      await f.h.svc.disable();
      vi.restoreAllMocks();
      await seen.closed;
      expect(seen.replyText(), `round ${round}`).toMatch(/^ACCESS_OFF: /);
      expect(seen.order, `round ${round}`).toEqual(['reply', 'end', 'close']);
      await f.h.enable();
    }
  }, 60_000);

  /** Server-side sockets never finish their graceful end, as for a peer that stopped reading. */
  function stickServerSockets() {
    const end = net.Socket.prototype.end;
    vi.spyOn(net.Socket.prototype, 'end').mockImplementation(function (this: net.Socket, ...args: unknown[]) {
      if ((this as net.Socket & { server?: unknown }).server) return this;
      return (end as (...a: unknown[]) => net.Socket).apply(this, args);
    } as never);
  }

  it('turns off within the grace period when a running call\'s socket never finishes closing, and the answer was sent first', async () => {
    f = await createReadFixture();
    await f.db.collection('orders').insertMany([{ _id: 1 }] as never);
    stickServerSockets();
    f.m.hold.arm('after');
    const seen = await observedCall(f.socketPath, f.token, { name: 'find', arguments: { ...f.on('orders'), limit: 1 } });
    await f.m.hold.waitEntered(1);
    const drain = AgentSession.prototype.drain;
    vi.spyOn(AgentSession.prototype, 'drain').mockImplementation(function (this: AgentSession, ...args) {
      f.m.hold.release();
      return drain.apply(this, args);
    });
    const startedAt = Date.now();
    await f.h.svc.disable();
    expect(Date.now() - startedAt).toBeLessThan(CLOSE_GRACE_MS + 1_500);
    await seen.closed;
    expect(seen.replyText()).toMatch(/^ACCESS_OFF: /);
    expect(seen.order[0]).toBe('reply');
    expect(f.h.svc.socketPath).toBeNull();
  }, 15_000);

  it('turns off within the grace period when a session closed earlier left its socket open', async () => {
    f = await createReadFixture();
    stickServerSockets();
    const seen = await observedCall(f.socketPath, f.token, { name: 'list_connections', arguments: {} });
    await vi.waitFor(() => expect(seen.replyText()).not.toBeNull());
    // The session is closed (and no longer tracked) but its socket never finishes ending.
    f.h.svc.revokeToken(f.tokenId);
    await vi.waitFor(() => expect(f.h.svc.sessionCount).toBe(0));
    const startedAt = Date.now();
    await f.h.svc.disable();
    expect(Date.now() - startedAt).toBeLessThan(CLOSE_GRACE_MS + 1_500);
    await seen.closed;
    expect(seen.socket.destroyed).toBe(true);
  }, 15_000);

  it('refuses a call that arrives during the drain at quit, and runs no read for it', async () => {
    f = await createReadFixture();
    await f.db.collection('orders').insertMany([{ _id: 1 }] as never);
    f.m.hold.arm('after');
    const first = await observedCall(f.socketPath, f.token, { name: 'find', arguments: { ...f.on('orders'), limit: 1 } });
    await f.m.hold.waitEntered(1);
    const drain = AgentSession.prototype.drain;
    let draining!: () => void;
    const started = new Promise<void>((resolve) => (draining = resolve));
    vi.spyOn(AgentSession.prototype, 'drain').mockImplementation(function (this: AgentSession, ...args) {
      draining();
      return drain.apply(this, args);
    });
    const stopping = f.h.svc.stop();
    await started;
    // The same session sends a second call while the first is still running.
    const replies: string[] = [];
    first.socket.on('data', (c: Buffer) => replies.push(c.toString('utf8')));
    const envelope = { _meta: { 'io.modelcontextprotocol/protocolVersion': MODERN, 'io.modelcontextprotocol/clientCapabilities': {} } };
    first.socket.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'find', arguments: { ...f.on('orders'), limit: 1 }, ...envelope } })}\n`,
    );
    await vi.waitFor(() => expect(replies.join('')).toContain('"id":2'));
    expect(replies.join('')).toContain("CANCELLED: L'Atelier is closing, so this call was stopped.");
    f.m.hold.release();
    await stopping;
    expect(f.m.hold.entered).toBe(1);
    expect(f.rows().filter((r) => r.tool === 'find')).toHaveLength(1);
  }, 15_000);
});
