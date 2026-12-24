// The palette's Recent group survives a relaunch: it is seeded from the
// `ui.commandPalette.mru` pref and every performed command writes it back.
import { Fragment, StrictMode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, within, act } from '../helpers/render';
import { MemoryRouter } from 'react-router-dom';
import {
  CommandPaletteRoot,
  usePaletteApi,
  _resetPaletteStoreForTests,
} from '../../src/commands/CommandPalette';
import { PaletteContextProvider } from '../../src/commands/PaletteContext';
import { useRegisterCommands } from '../../src/commands/useRegisterCommands';
import { commandRegistry } from '../../src/commands/registry';
import { installAtelierMock, uninstallAtelierMock } from '../helpers/atelierMock';
import { notify } from '../../src/theme/notifications';

const KEY = 'ui.commandPalette.mru';

function Commands() {
  useRegisterCommands(
    [
      { id: 'test.alpha', title: 'Test Alpha', group: 'general', perform: () => {} },
      { id: 'test.beta', title: 'Test Beta', group: 'general', perform: () => {} },
    ],
    [],
  );
  return null;
}

function ToggleButton() {
  const palette = usePaletteApi();
  return <button onClick={palette.toggle}>toggle</button>;
}

function mount({ strict = false } = {}) {
  const Mode = strict ? StrictMode : Fragment;
  render(
    <Mode>
      <MemoryRouter>
        <PaletteContextProvider>
          <CommandPaletteRoot>
            <Commands />
            <ToggleButton />
          </CommandPaletteRoot>
        </PaletteContextProvider>
      </MemoryRouter>
    </Mode>,
  );
}

/** Row titles under the "Recent" header, top to bottom; [] when there is no such group. */
function recentTitles(): string[] {
  const header = screen.queryByText('Recent');
  if (!header) return [];
  return within(header.parentElement!)
    .getAllByRole('option')
    .map((o) => o.textContent ?? '');
}

afterEach(() => {
  uninstallAtelierMock();
  commandRegistry._resetForTests();
  _resetPaletteStoreForTests();
});

describe('palette history persists across launches', () => {
  it('seeds the Recent group from the stored history', async () => {
    const get = vi.fn(async (key: string) => (key === KEY ? ['test.beta'] : null));
    installAtelierMock({ prefs: { get } as never });
    mount();
    await waitFor(() => expect(get).toHaveBeenCalledWith(KEY));

    fireEvent.click(screen.getByText('toggle'));
    await waitFor(() => expect(recentTitles()).toEqual(['Test Beta']));
  });

  it('writes the performed command to the front of the stored history', async () => {
    const set = vi.fn(async (_k: string, v: unknown) => v);
    installAtelierMock({
      prefs: { get: async (key: string) => (key === KEY ? ['test.beta'] : null), set } as never,
    });
    mount();
    fireEvent.click(screen.getByText('toggle'));
    await waitFor(() => expect(recentTitles()).toEqual(['Test Beta']));

    fireEvent.click(screen.getByText('Test Alpha'));

    await waitFor(() => expect(set).toHaveBeenCalledWith(KEY, ['test.alpha', 'test.beta']));
    // The seed itself is not written back: only a performed command writes.
    expect(set).toHaveBeenCalledTimes(1);
  });

  it('ignores a stored id that no registered command has', async () => {
    installAtelierMock({
      prefs: { get: async (key: string) => (key === KEY ? ['gone.command', 'test.alpha'] : null) } as never,
    });
    mount();
    fireEvent.click(screen.getByText('toggle'));
    await waitFor(() => expect(recentTitles()).toEqual(['Test Alpha']));
  });

  it('ignores a stored value that is not a list of strings', async () => {
    installAtelierMock({
      prefs: { get: async (key: string) => (key === KEY ? ['test.alpha', 7] : null) } as never,
    });
    mount();
    fireEvent.click(screen.getByText('toggle'));
    // Give the read a chance to land before asserting nothing was seeded.
    await waitFor(() => expect(screen.getByText('Test Beta')).toBeTruthy());
    await Promise.resolve();
    expect(recentTitles()).toEqual([]);
  });

  it('starts with an empty Recent group when the read fails, and still works', async () => {
    const get = vi.fn(async () => {
      throw new Error('prefs unavailable');
    });
    installAtelierMock({ prefs: { get } as never });
    mount();
    await waitFor(() => expect(get).toHaveBeenCalled());

    fireEvent.click(screen.getByText('toggle'));
    expect(screen.getByText('Test Alpha')).toBeTruthy();
    expect(recentTitles()).toEqual([]);
  });

  it('keeps a command performed before the stored history arrives, ahead of it, and writes the two merged', async () => {
    let release: (v: string[]) => void = () => {};
    const set = vi.fn(async (_k: string, v: unknown) => v);
    installAtelierMock({
      prefs: {
        get: (key: string) =>
          key === KEY ? new Promise<string[]>((r) => { release = r; }) : Promise.resolve(null),
        set,
      } as never,
    });
    mount();
    fireEvent.click(screen.getByText('toggle'));
    fireEvent.click(screen.getByText('Test Alpha'));
    // Writing now would overwrite the stored history with this one command.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(set).not.toHaveBeenCalled();

    await act(async () => {
      release(['test.beta']);
    });

    await waitFor(() => expect(set).toHaveBeenCalledWith(KEY, ['test.alpha', 'test.beta']));
    expect(set).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText('toggle'));
    await waitFor(() => expect(recentTitles()).toEqual(['Test Alpha', 'Test Beta']));
  });

  it('saves a command performed after the history renders but before its effects run', async () => {
    let release: (v: string[]) => void = () => {};
    const set = vi.fn(async (_k: string, v: unknown) => v);
    installAtelierMock({
      prefs: {
        get: (key: string) =>
          key === KEY ? new Promise<string[]>((r) => { release = r; }) : Promise.resolve(null),
        set,
      } as never,
    });
    mount();
    fireEvent.click(screen.getByText('toggle'));
    const alpha = screen.getByText('Test Alpha');

    // `act` and `waitFor` both let pending effects run before they return, which
    // closes the gap under test. A MutationObserver reports in the microtask
    // after React's commit, ahead of the task that runs its passive effects.
    const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const actEnvironment = env.IS_REACT_ACT_ENVIRONMENT;
    env.IS_REACT_ACT_ENVIRONMENT = false;
    let observer: MutationObserver | undefined;
    try {
      const clicked = new Promise<void>((resolve) => {
        observer = new MutationObserver(() => {
          if (!screen.queryByText('Recent')) return;
          observer?.disconnect();
          alpha.click();
          resolve();
        });
        observer.observe(document.body, { childList: true, subtree: true });
      });
      release(['test.beta']);
      await clicked;
      await new Promise((r) => setTimeout(r, 50));
    } finally {
      observer?.disconnect();
      env.IS_REACT_ACT_ENVIRONMENT = actEnvironment;
    }

    expect(set.mock.calls).toEqual([[KEY, ['test.alpha', 'test.beta']]]);
  });

  it('writes once per performed command under StrictMode, and never the seed', async () => {
    const set = vi.fn(async (_k: string, v: unknown) => v);
    installAtelierMock({
      prefs: { get: async (key: string) => (key === KEY ? ['test.beta'] : null), set } as never,
    });
    mount({ strict: true });
    fireEvent.click(screen.getByText('toggle'));
    await waitFor(() => expect(recentTitles()).toEqual(['Test Beta']));
    await act(async () => {});
    expect(set).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(screen.getByText('Test Alpha'));
    });

    expect(set.mock.calls).toEqual([[KEY, ['test.alpha', 'test.beta']]]);
  });

  it('never writes over a stored history it could not read, and logs the failed read', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const set = vi.fn(async (_k: string, v: unknown) => v);
    installAtelierMock({
      prefs: {
        get: async () => {
          throw new Error('prefs unavailable');
        },
        set,
      } as never,
    });
    mount();
    await waitFor(() => expect(warn).toHaveBeenCalled());
    expect(String(warn.mock.calls[0][0])).toContain('command history');

    fireEvent.click(screen.getByText('toggle'));
    fireEvent.click(screen.getByText('Test Alpha'));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(set).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('tells the user once when the history cannot be saved', async () => {
    const notifyError = vi.spyOn(notify, 'error');
    installAtelierMock({
      prefs: {
        get: async () => null,
        set: async () => {
          throw new Error('disk full');
        },
      } as never,
    });
    mount();
    fireEvent.click(screen.getByText('toggle'));
    fireEvent.click(screen.getByText('Test Alpha'));

    await waitFor(() =>
      expect(notifyError).toHaveBeenCalledWith('Could not save the command history', {
        id: 'palette-history-save-failed',
      }),
    );
    notifyError.mockRestore();
  });
});
