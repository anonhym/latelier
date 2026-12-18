// Connect an Agent (X30 §6): "copied" only once main resolves, a cancel leaves
// step 1, a second Copy regenerates the same Agent, "Connected" on its first
// session, and never a token in the DOM.
import React from 'react';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '../helpers/render';
import { installAtelierMock, uninstallAtelierMock } from '../helpers/atelierMock';
import { agentState, liveSession, token } from '../helpers/agentsWorkspace';
import { ConnectAgentPanel } from '../../src/features/agents/ConnectAgentPanel';
import { useAgentsTab } from '../../src/features/agents/useAgentsTab';
import type { AgentsPage } from '../../src/features/agents/agentsPage';
import type { AgentAccessState, AgentCopyResult } from '@shared/types';

afterEach(() => {
  uninstallAtelierMock();
  vi.restoreAllMocks();
});

/** A real-looking token that must never reach the screen. */
const SECRET = 'lat_agent_1234567890abcdefSECRET';

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

/**
 * The panel as the Agents tab draws it: its state lives in `useAgentsTab`,
 * above the panel, and `shown` false stands for any page or tab in front of it.
 */
function Tab({ state, tokenId, shown, onNavigate, nonce = 0 }: { state: AgentAccessState; tokenId?: string; shown: boolean; onNavigate: (p: AgentsPage) => void; nonce?: number }) {
  const tab = useAgentsTab();
  const { show } = tab;
  // `nonce` stands for choosing the page again from a menu: `show` runs once more with the same page.
  React.useEffect(() => show(tokenId ? { kind: 'connect', tokenId } : { kind: 'connect' }), [show, tokenId, nonce]);
  if (!shown || !tab.open || tab.page.kind !== 'connect') return null;
  return <ConnectAgentPanel state={state} tokenId={tab.page.tokenId} drafts={tab.connectDrafts} onAction={tab.connectAction} onNavigate={onNavigate} />;
}

function mount(state: AgentAccessState = agentState(), tokenId?: string) {
  const connect = deferred<AgentCopyResult>();
  const connectClient = vi.fn(() => connect.promise);
  const copySetup = vi.fn(async ({ id }: { id: string }) => ({ tokenId: id, copiedAt: '2026-11-27T11:30:00.000Z' }));
  installAtelierMock({ agentAccess: { connectClient, copySetup } });
  const onNavigate = vi.fn();
  let current = state;
  let opened = 0;
  const view = render(<Tab state={state} tokenId={tokenId} shown onNavigate={onNavigate} />);
  return {
    connect,
    connectClient,
    copySetup,
    onNavigate,
    rerender: (next: AgentAccessState) => {
      current = next;
      view.rerender(<Tab state={next} tokenId={tokenId} shown onNavigate={onNavigate} />);
    },
    reopen: () => view.rerender(<Tab state={current} tokenId={tokenId} shown onNavigate={onNavigate} nonce={++opened} />),
    setShown: (shown: boolean) => view.rerender(<Tab state={current} tokenId={tokenId} shown={shown} onNavigate={onNavigate} />),
  };
}

const nameInput = () => screen.getByLabelText('Name') as HTMLInputElement;
const copyButton = () => within(screen.getByTestId('connect-step-1')).getByRole('button');
const chooseClient = (label: string) => fireEvent.click(within(screen.getByRole('tablist', { name: 'Client' })).getByRole('tab', { name: label }));

describe('the Connect an Agent panel', () => {
  it('reports copied only once main resolves, then turns step 1 green with the time and a toast', async () => {
    const { connect, connectClient } = mount();
    expect((copyButton() as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(nameInput(), { target: { value: ' Work laptop ' } });
    chooseClient('Cursor');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Connect “Work laptop”');
    fireEvent.click(copyButton());
    expect(connectClient).toHaveBeenCalledWith({ name: 'Work laptop', client: 'cursor' });
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId('connect-copied')).toBeNull();
    expect(screen.getByTestId('connect-step-1').dataset.done).toBeUndefined();

    const copiedAt = new Date(2026, 10, 27, 11, 2).toISOString();
    await act(async () => connect.resolve({ tokenId: 'tok-1', copiedAt }));
    const copied = await screen.findByTestId('connect-copied');
    expect(copied.textContent).toContain('Copied to your clipboard at 11:02');
    expect(copied.textContent).toContain('If it is still in your clipboard at 11:07');
    expect(screen.getByTestId('connect-step-1').dataset.done).toBe('true');
    expect(await screen.findByText('Cursor setup copied')).toBeTruthy();
    expect(screen.getByText('It contains the Agent Token for “Work laptop”. Paste it into Cursor now.')).toBeTruthy();
    expect(screen.getByTestId('connect-waiting').textContent).toContain('Waiting for Cursor to connect with this token…');
  });

  it('leaves step 1 as it was on a cancel', async () => {
    const { connect } = mount();
    fireEvent.change(nameInput(), { target: { value: 'Work laptop' } });
    fireEvent.click(copyButton());
    await act(async () => connect.resolve({ cancelled: true }));
    expect(screen.queryByTestId('connect-copied')).toBeNull();
    expect(screen.queryByTestId('connect-waiting')).toBeNull();
    expect(screen.getByTestId('connect-step-1').dataset.done).toBeUndefined();
    expect(nameInput().readOnly).toBe(false);
    expect(copyButton().textContent).toBe('Copy Claude Code (command) setup…');
  });

  it('a second Copy regenerates the same Agent, never a second one', async () => {
    const { connect, connectClient, copySetup } = mount();
    fireEvent.change(nameInput(), { target: { value: 'Work laptop' } });
    fireEvent.click(copyButton());
    await act(async () => connect.resolve({ tokenId: 'tok-1', copiedAt: new Date().toISOString() }));
    await screen.findByTestId('connect-copied');
    expect(nameInput().readOnly).toBe(true);
    chooseClient('Claude Desktop');
    // The clipboard holds another client's setup: step 1 is open again.
    expect(screen.getByTestId('connect-step-1').dataset.done).toBeUndefined();
    expect(copyButton().textContent).toBe('Copy setup again…');
    fireEvent.click(copyButton());
    await waitFor(() => expect(copySetup).toHaveBeenCalledWith({ id: 'tok-1', client: 'claude-desktop' }));
    expect(connectClient).toHaveBeenCalledTimes(1);
  });

  it('keeps the panel across leaving and coming back: a second Copy regenerates, never a second Agent', async () => {
    const { connect, connectClient, copySetup, setShown } = mount();
    fireEvent.change(nameInput(), { target: { value: 'Work laptop' } });
    chooseClient('Cursor');
    fireEvent.click(copyButton());
    const copiedAt = new Date(2026, 10, 27, 11, 2).toISOString();
    await act(async () => connect.resolve({ tokenId: 'tok-1', copiedAt }));
    await screen.findByTestId('connect-copied');
    setShown(false);
    expect(screen.queryByTestId('connect-agent-panel')).toBeNull();
    setShown(true);
    expect(screen.getByTestId('connect-copied').textContent).toContain('Copied to your clipboard at 11:02');
    expect(nameInput().readOnly).toBe(true);
    fireEvent.click(copyButton());
    await waitFor(() => expect(copySetup).toHaveBeenCalledWith({ id: 'tok-1', client: 'cursor' }));
    expect(connectClient).toHaveBeenCalledTimes(1);
  });

  it('keeps a typed name across leaving before any copy', () => {
    const { setShown } = mount();
    fireEvent.change(nameInput(), { target: { value: 'Draft' } });
    setShown(false);
    setShown(true);
    expect(nameInput().value).toBe('Draft');
  });

  it('turns to Connected on the first session with that token, with a link to it', async () => {
    const { connect, rerender, onNavigate } = mount();
    fireEvent.change(nameInput(), { target: { value: 'Work laptop' } });
    fireEvent.click(copyButton());
    // Copied before the fixture sessions began (they started 34 minutes ago).
    await act(async () => connect.resolve({ tokenId: 'tok-1', copiedAt: new Date(Date.now() - 60 * 60_000).toISOString() }));
    rerender(agentState({ tokens: [token('tok-1', 'Work laptop')], sessions: [liveSession({ id: 'other', tokenId: 'tok-9' })] }));
    expect(screen.queryByTestId('connect-connected')).toBeNull();
    rerender(
      agentState({
        tokens: [token('tok-1', 'Work laptop')],
        sessions: [liveSession({ id: 'mine', tokenId: 'tok-1', tokenName: 'Work laptop', clientName: 'cursor', clientVersion: '1.4', folder: null })],
      }),
    );
    const connected = await screen.findByTestId('connect-connected');
    expect(connected.textContent).toContain('Connected: cursor 1.4');
    expect(screen.queryByTestId('connect-waiting')).toBeNull();
    fireEvent.click(within(connected).getByRole('button', { name: 'View session' }));
    expect(onNavigate).toHaveBeenCalledWith(expect.objectContaining({ kind: 'session', sessionId: 'mine', agentName: 'Work laptop', where: 'cursor' }));
  });

  it("shows the client's setup with the placeholder, and no token ever", async () => {
    const { connect } = mount();
    const snippet = screen.getByTestId('connect-snippet');
    expect(snippet.textContent).toContain('claude mcp add latelier');
    expect(within(snippet).getByText('YOUR_TOKEN').tagName).toBe('MARK');
    chooseClient('Claude Code (JSON)');
    expect(screen.getByTestId('connect-snippet').textContent).toContain('"type":"stdio"');
    fireEvent.change(nameInput(), { target: { value: 'Work laptop' } });
    fireEvent.click(copyButton());
    await act(async () => connect.resolve({ tokenId: SECRET, copiedAt: new Date().toISOString() }));
    await screen.findByTestId('connect-copied');
    expect(document.body.innerHTML).not.toContain(SECRET);
  });

  it('copies again for an existing Agent from the start', async () => {
    const { copySetup, connectClient } = mount(agentState({ tokens: [token('t-old', 'desktop')] }), 't-old');
    expect(nameInput().value).toBe('desktop');
    expect(nameInput().readOnly).toBe(true);
    fireEvent.click(copyButton());
    await waitFor(() => expect(copySetup).toHaveBeenCalledWith({ id: 't-old', client: 'claude-code-cli' }));
    expect(connectClient).not.toHaveBeenCalled();
  });

  describe('when Copy cannot work yet (X30 §6)', () => {
    it('disables Copy and says Agent Access is off', () => {
      mount(agentState({ enabled: false }));
      fireEvent.change(nameInput(), { target: { value: 'Work laptop' } });
      expect((copyButton() as HTMLButtonElement).disabled).toBe(true);
      expect(screen.getByTestId('connect-copy-blocked').textContent).toBe('Agent Access is off');
    });

    it('disables Copy and says the bridge is not installed', () => {
      mount(agentState({ bridgeInstalled: false }));
      fireEvent.change(nameInput(), { target: { value: 'Work laptop' } });
      expect((copyButton() as HTMLButtonElement).disabled).toBe(true);
      expect(screen.getByTestId('connect-copy-blocked').textContent).toBe('The Agent Bridge is not installed');
    });

    it('leaves Copy enabled, with no reason, when both are fine', () => {
      mount(agentState());
      fireEvent.change(nameInput(), { target: { value: 'Work laptop' } });
      expect((copyButton() as HTMLButtonElement).disabled).toBe(false);
      expect(screen.queryByTestId('connect-copy-blocked')).toBeNull();
    });

    it('blocks a reconnect the same way, and never calls main', () => {
      const { copySetup } = mount(agentState({ enabled: false, tokens: [token('t-old', 'desktop')] }), 't-old');
      expect((copyButton() as HTMLButtonElement).disabled).toBe(true);
      fireEvent.click(copyButton());
      expect(copySetup).not.toHaveBeenCalled();
    });
  });

  describe('reconnecting an existing Agent (X30 §6)', () => {
    const OLD = token('t-old', 'desktop');
    const withSession = (over: Parameters<typeof liveSession>[0]) =>
      agentState({ tokens: [OLD], sessions: [liveSession({ tokenId: 't-old', tokenName: 'desktop', clientName: 'cursor', clientVersion: '1.4', ...over })] });

    it('is bound to that Agent: its name shown, no name to type, reconnect wording', () => {
      mount(agentState({ tokens: [OLD] }), 't-old');
      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Reconnect desktop');
      expect(nameInput().value).toBe('desktop');
      expect(nameInput().readOnly).toBe(true);
      expect(screen.getByTestId('connect-step-1').textContent).toContain('Copy the setup again (this replaces the old token; its live sessions end)');
    });

    it('a first connect keeps the connect wording after its copy', async () => {
      const { connect } = mount();
      fireEvent.change(nameInput(), { target: { value: 'Work laptop' } });
      fireEvent.click(copyButton());
      await act(async () => connect.resolve({ tokenId: 'tok-1', copiedAt: new Date().toISOString() }));
      await screen.findByTestId('connect-copied');
      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Connect “Work laptop”');
      expect(screen.getByTestId('connect-waiting').textContent).toContain('Waiting for Claude Code (command) to connect with this token…');
    });

    it('waits for the Agent to reconnect, then completes on a session started after the copy', async () => {
      const copiedAt = new Date(Date.now() - 60_000).toISOString();
      const m = mount(agentState({ tokens: [OLD] }), 't-old');
      m.copySetup.mockResolvedValueOnce({ tokenId: 't-old', copiedAt });
      fireEvent.click(copyButton());
      await waitFor(() => expect(m.copySetup).toHaveBeenCalledWith({ id: 't-old', client: 'claude-code-cli' }));
      expect((await screen.findByTestId('connect-waiting')).textContent).toContain('Waiting for desktop to reconnect…');
      // The old session began before the copy: copying ended it, so it is not the reconnect.
      m.rerender(withSession({ id: 'before', startedAt: new Date(Date.now() - 5 * 60_000).toISOString() }));
      expect(screen.queryByTestId('connect-connected')).toBeNull();
      m.rerender(withSession({ id: 'after', startedAt: new Date().toISOString() }));
      const connected = await screen.findByTestId('connect-connected');
      expect(connected.textContent).toContain('Connected: cursor 1.4');
      fireEvent.click(within(connected).getByRole('button', { name: 'View session' }));
      expect(m.onNavigate).toHaveBeenCalledWith(expect.objectContaining({ kind: 'session', sessionId: 'after', tokenId: 't-old', agentName: 'desktop' }));
    });

    it('opens afresh each time it is chosen from the menu: an earlier copy is not ticked', async () => {
      const m = mount(agentState({ tokens: [OLD] }), 't-old');
      fireEvent.click(copyButton());
      await screen.findByTestId('connect-copied');
      expect(m.copySetup).toHaveBeenCalledTimes(1);
      m.reopen();
      expect(screen.queryByTestId('connect-copied')).toBeNull();
      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Reconnect desktop');
      expect(m.copySetup).toHaveBeenCalledTimes(1);
    });
  });

  it('says the Agent is gone when it is revoked while its reconnect panel is open, with a way back', () => {
    const m = mount(agentState({ tokens: [token('t-old', 'desktop')] }), 't-old');
    expect(screen.getByTestId('connect-agent-panel')).toBeTruthy();
    m.rerender(agentState({ tokens: [] }));
    expect(screen.queryByTestId('connect-agent-panel')).toBeNull();
    expect(screen.getByTestId('connect-agent-missing').textContent).toContain('This Agent no longer exists: it was revoked.');
    fireEvent.click(screen.getByRole('button', { name: 'Back to Agents' }));
    expect(m.onNavigate).toHaveBeenCalledWith({ kind: 'home' });
  });

  describe('the setup text names the server (X30 §6)', () => {
    const two = [token('t-first', 'Work laptop', { createdAt: '2026-11-01T00:00:00.000Z' }), token('t-second', 'Mac Mini', { createdAt: '2026-11-02T00:00:00.000Z' })];
    const setups = {
      't-first': { serverName: 'latelier', templates: { ...agentState().snippetTemplates } },
      't-second': {
        serverName: 'latelier-mac-mini',
        templates: {
          ...agentState().snippetTemplates,
          'claude-code-cli': 'claude mcp add latelier-mac-mini --scope user -e LATELIER_AGENT_TOKEN=YOUR_TOKEN -- /bridge/latelier-agent-bridge',
          cursor: '{"mcpServers":{"latelier-mac-mini":{"env":{"LATELIER_AGENT_TOKEN":"YOUR_TOKEN"}}}}',
        },
      },
    };

    it("shows how to check and remove the server, under the Agent's own name", () => {
      mount(agentState({ tokens: two, agentSetups: setups }), 't-second');
      expect(screen.getByTestId('connect-snippet').textContent).toContain('claude mcp add latelier-mac-mini ');
      const after = screen.getByTestId('connect-after-paste').textContent!;
      expect(after).toContain('claude mcp list should show latelier-mac-mini connected.');
      expect(after).toContain('claude mcp remove latelier-mac-mini --scope user');
      expect(after).toContain('"/bridge/latelier-agent-bridge" --doctor');
    });

    it('a second new Agent previews the name its copy will write, not latelier', () => {
      const taken = agentState({
        tokens: [two[0]!],
        newAgentSetup: {
          serverName: 'latelier-AGENT_NAME',
          templates: { ...agentState().snippetTemplates, 'claude-code-cli': 'claude mcp add latelier-AGENT_NAME --scope user -e LATELIER_AGENT_TOKEN=YOUR_TOKEN -- /b' },
        },
      });
      mount(taken);
      expect(screen.getByTestId('connect-snippet').textContent).toContain('claude mcp add latelier-AGENT_NAME ');
      expect(screen.getByTestId('connect-after-paste').textContent).toContain('claude mcp remove latelier-AGENT_NAME --scope user');
    });

    it('a new Agent shows the first Agent\'s name, and the first Agent keeps latelier', () => {
      mount(agentState());
      expect(screen.getByTestId('connect-after-paste').textContent).toContain('claude mcp remove latelier --scope user');
    });

    it('merge text for a JSON client names the derived key, and only the command client has check lines', () => {
      mount(agentState({ tokens: two, agentSetups: setups }), 't-second');
      chooseClient('Cursor');
      expect(screen.getByTestId('connect-step-2').textContent).toContain('merge its latelier-mac-mini entry');
      expect(screen.getByTestId('connect-snippet').textContent).toContain('"latelier-mac-mini"');
      expect(screen.queryByTestId('connect-after-paste')).toBeNull();
    });
  });

  it('goes back to Home', () => {
    const { onNavigate } = mount();
    fireEvent.click(screen.getByRole('button', { name: 'Agents' }));
    expect(onNavigate).toHaveBeenCalledWith({ kind: 'home' });
  });
});
