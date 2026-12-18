// Setup & capabilities (X30 §7): the switch, the bridge, troubleshooting and
// what an Agent can and never does.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '../helpers/render';
import { installAtelierMock, uninstallAtelierMock } from '../helpers/atelierMock';
import { agentState } from '../helpers/agentsWorkspace';
import { SetupCapabilities } from '../../src/features/agents/SetupCapabilities';
import type { AgentAccessState } from '@shared/types';
import type { IpcApi } from '@shared/ipc';

afterEach(() => {
  uninstallAtelierMock();
  vi.restoreAllMocks();
});

function mount(state: AgentAccessState, agentAccess: Partial<IpcApi['agentAccess']> = {}) {
  installAtelierMock({ agentAccess });
  render(<SetupCapabilities state={state} />);
}

describe('Setup & capabilities', () => {
  it('turns Agent Access on through main, and off at once', async () => {
    const requestEnable = vi.fn(async () => ({ enabled: true }));
    const disable = vi.fn(async () => ({ enabled: false as const }));
    mount(agentState({ enabled: false }), { requestEnable, disable });
    expect(screen.getByTestId('agent-access-status').textContent).toBe('Agent Access is off');
    fireEvent.click(screen.getByRole('switch', { name: 'Agent Access' }));
    await waitFor(() => expect(requestEnable).toHaveBeenCalled());
    uninstallAtelierMock();
    document.body.textContent = '';
    mount(agentState(), { requestEnable, disable });
    fireEvent.click(screen.getByRole('switch', { name: 'Agent Access' }));
    await waitFor(() => expect(disable).toHaveBeenCalled());
  });

  it('says Agent Access is on but could not listen, beside the switch, and nothing when it listens or is off', () => {
    mount(agentState({ listenError: 'the socket path is in use' }));
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe("Agent Access is on, but L'Atelier could not start listening: the socket path is in use.");
    expect(screen.getByRole('switch', { name: 'Agent Access' }).closest('section')).toBe(alert.closest('section'));
    uninstallAtelierMock();
    document.body.textContent = '';
    mount(agentState({ listenError: null }));
    expect(screen.queryByRole('alert')).toBeNull();
    uninstallAtelierMock();
    document.body.textContent = '';
    mount(agentState({ enabled: false, listenError: 'the socket path is in use' }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows the bridge and removes it, saying so when main refuses', async () => {
    const removeBridge = vi.fn(async () => {
      throw Object.assign(new Error('Turn off Agent Access before removing the bridge.'), { code: 'CONFLICT' });
    });
    mount(agentState(), { removeBridge });
    expect(screen.getByTestId('agents-bridge-state').textContent).toBe('Installed');
    expect(screen.getByText('/bridge/latelier-agent-bridge')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Remove bridge' }));
    expect(await screen.findByText(/Turn off Agent Access before removing the bridge/)).toBeTruthy();
  });

  it('says why the bridge is not installed, and Retry asks main to copy it again', async () => {
    const installBridge = vi.fn(async () => agentState({ bridgeInstalled: true }));
    mount(agentState({ bridgeInstalled: false, bridgeError: 'the disk is full' }), { installBridge });
    expect(screen.getByTestId('agents-bridge-state').textContent).toBe('The Agent Bridge is not installed: the disk is full.');
    expect(screen.queryByRole('button', { name: 'Remove bridge' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(installBridge).toHaveBeenCalledTimes(1));
  });

  it("offers no Retry when the build does not include the bridge, since a copy cannot help", () => {
    mount(agentState({ bridgeInstalled: false, bridgeError: "this build of L'Atelier does not include it" }));
    expect(screen.getByTestId('agents-bridge-state').textContent).toBe("The Agent Bridge is not installed: this build of L'Atelier does not include it.");
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it('shows no Retry once the bridge is installed', () => {
    mount(agentState());
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it('says so when Retry itself cannot reach main', async () => {
    const installBridge = vi.fn(async () => {
      throw new Error('boom');
    });
    mount(agentState({ bridgeInstalled: false, bridgeError: null }), { installBridge });
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText(/boom/)).toBeTruthy();
  });

  it('keeps troubleshooting collapsed, with the socket and the Windows pipe caveat', async () => {
    mount(agentState({ platformCaveat: 'windows-pipe' }));
    const toggle = screen.getByRole('button', { name: /Troubleshooting/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('/tmp/latelier.sock')).toBeTruthy();
    expect(screen.getByTestId('agent-windows-caveat').textContent).toMatch(/named pipe/);
  });

  it("lists X30's tool groups, the limits, what an Agent never does and prompts that work", () => {
    mount(agentState({ bridgeInstalled: false }));
    expect(screen.getByTestId('agents-bridge-state').textContent).toBe('The Agent Bridge is not installed.');
    expect(screen.queryByRole('button', { name: 'Remove bridge' })).toBeNull();
    for (const group of ['Explore', 'Read', 'Check', 'Relations', 'Propose']) {
      expect(screen.getByRole('heading', { level: 3, name: group })).toBeTruthy();
    }
    expect(screen.getByText('propose_reference_rule')).toBeTruthy();
    expect(screen.getByText('get_proposal')).toBeTruthy();
    expect(screen.getByText('Read the status of a Proposal or a Note Proposal it filed, and for Notes which lines were saved or declined.')).toBeTruthy();
    expect(screen.getByText('list_proposals')).toBeTruthy();
    expect(screen.getByText('List the Proposals it filed, with what you decided.')).toBeTruthy();
    // X30 §7: collection stats and server info under Explore, distinct values under Read.
    for (const tool of ['collection_stats', 'server_info', 'distinct']) expect(screen.getByText(tool)).toBeTruthy();
    expect(screen.getByText(/^Collection stats: /)).toBeTruthy();
    expect(screen.getByText(/^Server info: /)).toBeTruthy();
    expect(screen.getByText(/^Distinct values of one field/)).toBeTruthy();
    expect(screen.getByText('explain_find · explain_aggregate')).toBeTruthy();
    expect(screen.getByText('50 / 200')).toBeTruthy();
    expect(screen.getByText('2 + 16')).toBeTruthy();
    expect(screen.getByText('running + waiting per Connection (15 s at most), then BUSY')).toBeTruthy();
    // The size card names the default and what a call can raise it to, as the server instructions do.
    expect(screen.getByText('64 KiB')).toBeTruthy();
    expect(screen.getByText('per answer by default (up to 1 MiB on request), cut cleanly and labelled')).toBeTruthy();
    expect(screen.getByText('Run $out or $merge')).toBeTruthy();
    expect(screen.getByText('Read admin, local, config or system.*')).toBeTruthy();
    expect(screen.getByText('“Propose Reference Rules for shop.orders”')).toBeTruthy();
  });
});
