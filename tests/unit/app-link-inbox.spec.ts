import { describe, it, expect, vi } from 'vitest';
import { AppLinkInbox, type LinkWindow } from '../../electron/links/appLinkInbox';

const ID = '123e4567-e89b-42d3-a456-426614174000';

function fakeWindow(over: Partial<LinkWindow> = {}): LinkWindow {
  return {
    isDestroyed: () => false,
    isMinimized: () => false,
    restore: vi.fn(),
    show: vi.fn(),
    focus: vi.fn(),
    sendLinkPing: vi.fn(),
    ...over,
  };
}

function inbox(opts: { window?: LinkWindow | null; ready?: boolean } = {}) {
  const createWindow = vi.fn();
  const onReceived = vi.fn();
  const w = opts.window === undefined ? fakeWindow() : opts.window;
  const box = new AppLinkInbox({ window: () => w, createWindow, ready: () => opts.ready ?? true, onReceived });
  return { box, createWindow, onReceived, w };
}

describe('AppLinkInbox', () => {
  it('brings the window forward and pings the renderer, which takes the parsed link once', () => {
    const { box, w, createWindow } = inbox();
    box.receive(`latelier://session/${ID}`);
    expect(w!.show).toHaveBeenCalled();
    expect(w!.focus).toHaveBeenCalled();
    expect(w!.sendLinkPing).toHaveBeenCalledTimes(1);
    expect(w!.restore).not.toHaveBeenCalled();
    expect(createWindow).not.toHaveBeenCalled();
    expect(box.take()).toEqual({ kind: 'session', sessionId: ID });
    expect(box.take()).toBeNull();
  });

  it('delivers a link with no one listening for what arrived', () => {
    const w = fakeWindow();
    const box = new AppLinkInbox({ window: () => w, createWindow: vi.fn(), ready: () => true });
    box.receive(`latelier://session/${ID}`);
    expect(w.sendLinkPing).toHaveBeenCalledTimes(1);
    expect(box.take()).toEqual({ kind: 'session', sessionId: ID });
  });

  it('does not show the window for a test instance, but still focuses and pings it', () => {
    const w = fakeWindow();
    const box = new AppLinkInbox({ window: () => w, createWindow: vi.fn(), ready: () => true, showWindow: false });
    box.receive(`latelier://session/${ID}`);
    expect(w.show).not.toHaveBeenCalled();
    expect(w.focus).toHaveBeenCalled();
    expect(w.sendLinkPing).toHaveBeenCalledTimes(1);
  });

  it('restores a minimised window', () => {
    const { box, w } = inbox({ window: fakeWindow({ isMinimized: () => true }) });
    box.receive(`latelier://call/${ID}`);
    expect(w!.restore).toHaveBeenCalled();
  });

  it('opens a window when there is none, and holds the link for its page', () => {
    const { box, createWindow } = inbox({ window: null });
    box.receive(`latelier://connection/${ID}`);
    expect(createWindow).toHaveBeenCalledTimes(1);
    expect(box.take()).toEqual({ kind: 'connection', connectionId: ID });
  });

  it('opens a window when the old one is destroyed, and does not touch it', () => {
    const old = fakeWindow({ isDestroyed: () => true });
    const { box, createWindow } = inbox({ window: old });
    box.receive(`latelier://connection/${ID}`);
    expect(createWindow).toHaveBeenCalledTimes(1);
    expect(old.focus).not.toHaveBeenCalled();
    expect(old.sendLinkPing).not.toHaveBeenCalled();
  });

  it('before the app is ready only holds the link', () => {
    const { box, w, createWindow } = inbox({ ready: false });
    box.receive(`latelier://proposal/${ID}`);
    expect(createWindow).not.toHaveBeenCalled();
    expect(w!.focus).not.toHaveBeenCalled();
    expect(w!.sendLinkPing).not.toHaveBeenCalled();
    expect(box.take()).toEqual({ kind: 'proposal', proposalId: ID });
  });

  it('keeps the newest link when two arrive before one is taken', () => {
    const { box } = inbox();
    box.receive(`latelier://session/${ID}`);
    box.receive(`latelier://call/${ID}`);
    expect(box.take()).toEqual({ kind: 'call', callId: ID });
    expect(box.take()).toBeNull();
  });

  it('holds a bad link as invalid, so the renderer can say so, and reports only its kind', () => {
    const { box, onReceived } = inbox();
    box.receive('latelier://session/../../etc');
    expect(onReceived).toHaveBeenCalledWith('invalid');
    expect(box.take()).toEqual({ kind: 'invalid' });
  });

  it('answers null when nothing arrived', () => {
    expect(inbox().box.take()).toBeNull();
  });
});
