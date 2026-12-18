import { describe, expect, it } from 'vitest';
import { NeedsYouFocus, type FocusableWindow } from '../../electron/services/needsYouFocus';

function fakeWindow(over: Partial<{ destroyed: boolean; minimized: boolean; loading: boolean }> = {}) {
  const calls: string[] = [];
  const state = { destroyed: false, minimized: false, loading: false, ...over };
  const w: FocusableWindow = {
    isDestroyed: () => state.destroyed,
    isMinimized: () => state.minimized,
    isLoading: () => state.loading,
    restore: () => void calls.push('restore'),
    show: () => void calls.push('show'),
    focus: () => void calls.push('focus'),
    sendFocusRequest: () => void calls.push('send'),
  };
  return { w, calls, state };
}

describe('NeedsYouFocus', () => {
  it('focuses a ready window and tells the renderer', () => {
    const { w, calls } = fakeWindow();
    new NeedsYouFocus({ window: () => w, createWindow: () => calls.push('create') }).request();
    expect(calls).toEqual(['show', 'focus', 'send']);
  });

  it('restores a minimized window first', () => {
    const { w, calls } = fakeWindow({ minimized: true });
    new NeedsYouFocus({ window: () => w, createWindow: () => undefined }).request();
    expect(calls).toEqual(['restore', 'show', 'focus', 'send']);
  });

  it('with no window, opens one and delivers only when its page has loaded', () => {
    const calls: string[] = [];
    let current: FocusableWindow | null = null;
    const focus = new NeedsYouFocus({
      window: () => current,
      createWindow: () => {
        calls.push('create');
        current = fakeWindow({ loading: true }).w;
      },
    });
    focus.request();
    expect(calls).toEqual(['create']);
    const { w, calls: wc } = fakeWindow();
    current = w;
    focus.onPageLoaded();
    expect(wc).toEqual(['show', 'focus', 'send']);
    focus.onPageLoaded();
    expect(wc).toEqual(['show', 'focus', 'send']);
  });

  it('treats a destroyed window as none', () => {
    const { w, calls } = fakeWindow({ destroyed: true });
    new NeedsYouFocus({ window: () => w, createWindow: () => calls.push('create') }).request();
    expect(calls).toEqual(['create']);
  });

  it('holds a click on a window that is still loading', () => {
    const { w, calls, state } = fakeWindow({ loading: true });
    const focus = new NeedsYouFocus({ window: () => w, createWindow: () => calls.push('create') });
    focus.request();
    expect(calls).toEqual([]);
    state.loading = false;
    focus.onPageLoaded();
    expect(calls).toEqual(['show', 'focus', 'send']);
  });

  it('delivers nothing on a load when no click was held', () => {
    const { w, calls } = fakeWindow();
    new NeedsYouFocus({ window: () => w, createWindow: () => undefined }).onPageLoaded();
    expect(calls).toEqual([]);
  });

  it('keeps the click held when the loaded window is already gone', () => {
    const calls: string[] = [];
    let current: FocusableWindow | null = null;
    const focus = new NeedsYouFocus({ window: () => current, createWindow: () => calls.push('create') });
    focus.request();
    focus.onPageLoaded();
    const { w, calls: wc } = fakeWindow();
    current = w;
    focus.onPageLoaded();
    expect(wc).toEqual(['show', 'focus', 'send']);
  });
});
