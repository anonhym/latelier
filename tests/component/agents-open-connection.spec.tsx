// X30 §10.1: a toast is held back only while the Needs you list is on screen,
// and an Open {Connection} from an Agents surface says so when it fails.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { notifications } from '@mantine/notifications';
import { fireEvent, screen, waitFor, within } from '../helpers/render';
import { uninstallAtelierMock } from '../helpers/atelierMock';
import { agentState, mountAgentsWorkspace, token } from '../helpers/agentsWorkspace';
import type { AgentConnectionRequest } from '@shared/types';

afterEach(() => {
  // Notifications live in a global store: one test's must not show in the next.
  notifications.clean();
  uninstallAtelierMock();
  vi.restoreAllMocks();
});

const request = (sessionId = 's1'): AgentConnectionRequest => ({
  sessionId,
  tokenName: 'laptop-claude',
  clientName: 'claude-code',
  folder: null,
  connectionId: 'c1',
  connectionName: 'Prod',
  firstAt: new Date().toISOString(),
  lastAt: new Date().toISOString(),
  count: 1,
  lastTool: 'find',
  database: 'shop',
  collection: 'orders',
  lastOutcome: 'refused',
});

const openHome = async () => within(await screen.findByTestId('agents-sidebar')).getByRole('button', { name: /^Home/ });
const toasts = () => screen.queryAllByTestId('agent-toast-request');

describe('toasts in Agents mode', () => {
  it('shows a new request while a collection tab is in front, though the sidebar is in Agents mode', async () => {
    const ws = mountAgentsWorkspace({ prefs: { 'sidebar.mode': 'agents' } });
    await screen.findByTestId('agents-sidebar');
    expect(screen.queryByTestId('agents-tab')).toBeNull();
    ws.push(agentState({ connectionRequests: [request()] }));
    await waitFor(() => expect(toasts()).toHaveLength(1));
  });

  it('holds a request back while the Agents tab is in front on Home, where the list shows it', async () => {
    const ws = mountAgentsWorkspace({ prefs: { 'sidebar.mode': 'agents' } });
    fireEvent.click(await openHome());
    await screen.findByTestId('needs-you');
    ws.push(agentState({ connectionRequests: [request()] }));
    await screen.findByTestId('needs-you-request');
    expect(toasts()).toHaveLength(0);
  });

  it('shows a request that arrives on another Agents page, where the list is not on screen', async () => {
    const ws = mountAgentsWorkspace({
      prefs: { 'sidebar.mode': 'agents' },
      state: agentState({ tokens: [token('t1', 'laptop-claude')] }),
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Setup & capabilities' }));
    await screen.findByTestId('agents-setup-capabilities');
    expect(screen.queryByTestId('needs-you')).toBeNull();
    ws.push(agentState({ tokens: [token('t1', 'laptop-claude')], connectionRequests: [request()] }));
    await waitFor(() => expect(toasts()).toHaveLength(1));
  });
});

describe('Open {Connection} from an Agents surface', () => {
  const openFromToast = async (connect: () => Promise<unknown>) => {
    const ws = mountAgentsWorkspace({ overrides: { mongo: { connect } as never } });
    ws.push(agentState({ connectionRequests: [request()] }));
    const toast = await screen.findByTestId('agent-toast-request');
    fireEvent.click(within(toast).getByRole('button', { name: 'Open Prod' }));
    await waitFor(() => expect(connect).toHaveBeenCalled());
  };

  it('says why when the connect settles with an error status, as main reports it', async () => {
    await openFromToast(vi.fn(async () => ({ id: 'c1', status: 'error', errorMessage: 'connection refused' })));
    expect(await screen.findByText('Could not open Prod. connection refused')).toBeTruthy();
  });

  it('says why when the connect call itself rejects', async () => {
    await openFromToast(
      vi.fn(async () => {
        throw { code: 'SYSTEM', message: 'bridge down' };
      }),
    );
    expect(await screen.findByText('Could not open Prod. bridge down')).toBeTruthy();
  });

  it('says nothing when the connect succeeds', async () => {
    const connect = vi.fn(async () => ({ id: 'c1', status: 'connected' }));
    await openFromToast(connect);
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText(/^Could not open/)).toBeNull();
  });
});
