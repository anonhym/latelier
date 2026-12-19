import { describe, it, expect, vi } from 'vitest';
import type { IpcMainInvokeEvent } from 'electron';
import { createRouter } from '../../electron/ipc/router';
import { registerAppLinkChannels } from '../../electron/ipc/handlers/appLinks';
import { IPC_CHANNELS } from '../../shared/ipc';
import { AppLinkInbox } from '../../electron/links/appLinkInbox';
import { invokeEvent, testSenderCheck } from '../helpers/ipcSender';

type Handler = (evt: IpcMainInvokeEvent, payload: unknown) => unknown;
type Envelope<T> = { ok: true; data: T } | { ok: false; error: { code: string; message: string } };

const ID = '123e4567-e89b-42d3-a456-426614174000';

function setup() {
  const handlers = new Map<string, Handler>();
  const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const router = createRouter({ handle: (c: string, fn: Handler) => void handlers.set(c, fn) }, testSenderCheck, log);
  const inbox = new AppLinkInbox({ window: () => null, createWindow: () => {}, ready: () => false });
  registerAppLinkChannels(router, inbox);
  const take = (payload: unknown) => handlers.get(IPC_CHANNELS.appTakePendingLink)!(invokeEvent, payload) as Promise<Envelope<unknown>>;
  return { inbox, take };
}

describe('app:takePendingLink', () => {
  it('answers the held link once, parsed, then null', async () => {
    const { inbox, take } = setup();
    inbox.receive(`latelier://collection/${ID}/shop/order%20lines`);
    expect(await take({})).toEqual({ ok: true, data: { kind: 'collection', connectionId: ID, database: 'shop', collection: 'order lines' } });
    expect(await take(undefined)).toEqual({ ok: true, data: null });
  });

  it('answers a bad link as invalid, not as its text', async () => {
    const { inbox, take } = setup();
    inbox.receive('latelier://connection/not-an-id');
    expect(await take(null)).toEqual({ ok: true, data: { kind: 'invalid' } });
  });

  it.each([['x'], [{ link: 'latelier://session/x' }]])('refuses a payload with a value: %j', async (payload) => {
    const { inbox, take } = setup();
    inbox.receive(`latelier://session/${ID}`);
    const res = await take(payload);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe('VALIDATION');
    // A refused ask takes nothing.
    expect(inbox.take()).toEqual({ kind: 'session', sessionId: ID });
  });
});
