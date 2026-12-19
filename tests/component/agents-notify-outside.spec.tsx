// The preference behind the OS notification, and the click that brings Agents
// Home forward (X30 §8).
import { describe, it, expect, afterEach, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '../helpers/render';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { installAtelierMock, uninstallAtelierMock } from '../helpers/atelierMock';
import { agentState } from '../helpers/agentsWorkspace';
import { SetupCapabilities } from '../../src/features/agents/SetupCapabilities';
import { FocusNeedsYou } from '../../src/features/agents/FocusNeedsYou';
import { takeAgentsPageRequest } from '../../src/features/agents/agentsNav';
import type { IpcApi } from '@shared/ipc';

afterEach(() => {
  uninstallAtelierMock();
  takeAgentsPageRequest();
  vi.restoreAllMocks();
});

const LABEL = "Notify me when an Agent needs me and L'Atelier is in the background";

function mountSetup(prefs: Partial<IpcApi['prefs']> = {}) {
  installAtelierMock({ prefs });
  render(<SetupCapabilities state={agentState()} />);
}

describe('the notification preference', () => {
  it('is off until the user turns it on, and a reachable switch with its own label', async () => {
    const get = vi.fn(async () => null) as IpcApi['prefs']['get'];
    mountSetup({ get });
    const sw = (await screen.findByRole('switch', { name: LABEL })) as HTMLInputElement;
    await waitFor(() => expect(get).toHaveBeenCalledWith('agents.notifyOutsideWindow'));
    expect(sw.checked).toBe(false);
  });

  it('shows the stored choice', async () => {
    mountSetup({ get: (async () => true) as IpcApi['prefs']['get'] });
    const sw = (await screen.findByRole('switch', { name: LABEL })) as HTMLInputElement;
    await waitFor(() => expect(sw.checked).toBe(true));
  });

  it('only a stored true reads as on', async () => {
    mountSetup({ get: (async () => 'yes') as IpcApi['prefs']['get'] });
    const sw = (await screen.findByRole('switch', { name: LABEL })) as HTMLInputElement;
    await act(async () => {});
    expect(sw.checked).toBe(false);
  });

  it('saves the choice both ways', async () => {
    const set = vi.fn(async (_k: string, v: unknown) => v) as unknown as IpcApi['prefs']['set'];
    mountSetup({ set });
    const sw = await screen.findByRole('switch', { name: LABEL });
    fireEvent.click(sw);
    expect(set).toHaveBeenLastCalledWith('agents.notifyOutsideWindow', true);
    await waitFor(() => expect((sw as HTMLInputElement).checked).toBe(true));
    fireEvent.click(sw);
    expect(set).toHaveBeenLastCalledWith('agents.notifyOutsideWindow', false);
  });

  it('puts the switch back and says so when main refuses to save it', async () => {
    const set = vi.fn(async () => {
      throw new Error('could not write');
    }) as unknown as IpcApi['prefs']['set'];
    mountSetup({ set });
    const sw = (await screen.findByRole('switch', { name: LABEL })) as HTMLInputElement;
    fireEvent.click(sw);
    expect(await screen.findByText(/could not write/)).toBeTruthy();
    await waitFor(() => expect(sw.checked).toBe(false));
  });

  it('keeps a choice made before the stored value arrives', async () => {
    let release: (v: unknown) => void = () => {};
    const get = (() => new Promise((resolve) => (release = resolve))) as unknown as IpcApi['prefs']['get'];
    mountSetup({ get });
    const sw = (await screen.findByRole('switch', { name: LABEL })) as HTMLInputElement;
    fireEvent.click(sw);
    await act(async () => release(false));
    expect(sw.checked).toBe(true);
  });
});

describe('a click on the notification', () => {
  function Where() {
    return <div data-testid="where">{useLocation().pathname}</div>;
  }

  function mountAt(path: string) {
    let push: () => void = () => {};
    const unsubscribe = vi.fn();
    installAtelierMock({
      agentAccess: {
        onFocusNeedsYou: (cb: () => void) => {
          push = cb;
          return unsubscribe;
        },
      },
    });
    const view = render(
      <MemoryRouter initialEntries={[path]}>
        <FocusNeedsYou />
        <Routes>
          <Route path="*" element={<Where />} />
        </Routes>
      </MemoryRouter>,
    );
    return { push: () => act(() => push()), unsubscribe, view };
  }

  it('asks for Agents Home, and goes to the Workspace from another screen', async () => {
    const { push } = mountAt('/');
    push();
    expect(takeAgentsPageRequest()).toEqual({ kind: 'home' });
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/workspace'));
  });

  it('stays on the Workspace when it is already there', () => {
    const { push } = mountAt('/workspace');
    push();
    expect(takeAgentsPageRequest()).toEqual({ kind: 'home' });
    expect(screen.getByTestId('where').textContent).toBe('/workspace');
  });

  it('stops listening when it goes away', () => {
    const { unsubscribe, view } = mountAt('/workspace');
    view.unmount();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });
});
