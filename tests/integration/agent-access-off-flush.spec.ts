import { afterEach, describe, expect, it, vi } from 'vitest';
import type net from 'node:net';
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
      // Not awaited: stopping waits for the held call, which waits for the release below.
      const off = f.h.svc.disable();
      f.m.hold.release();
      await off;
      await seen.closed;
      expect(seen.replyText(), `round ${round}`).toMatch(/^ACCESS_OFF: /);
      expect(seen.order, `round ${round}`).toEqual(['reply', 'end', 'close']);
      await f.h.enable();
    }
  }, 60_000);

  it('turns off within the grace period when a client never lets its socket close, destroying what is left', async () => {
    f = await createReadFixture();
    await f.db.collection('orders').insertMany([{ _id: 1 }] as never);
    // A close that never completes, as for a peer that stopped reading: the graceful end is not enough.
    vi.spyOn(AgentSession.prototype, 'close').mockImplementation(() => undefined);
    f.m.hold.arm('after');
    const seen = await observedCall(f.socketPath, f.token, { name: 'find', arguments: { ...f.on('orders'), limit: 1 } });
    await f.m.hold.waitEntered(1);
    const startedAt = Date.now();
    const off = f.h.svc.disable();
    f.m.hold.release();
    await off;
    expect(Date.now() - startedAt).toBeLessThan(CLOSE_GRACE_MS + 1_500);
    await seen.closed;
    expect(seen.socket.destroyed).toBe(true);
    // The answer was queued before the sockets were cut.
    expect(seen.replyText()).toMatch(/^ACCESS_OFF: /);
    expect(seen.order[0]).toBe('reply');
    expect(f.h.svc.socketPath).toBeNull();
  }, 15_000);
});
