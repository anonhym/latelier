// X30 §10.3: the status bar says how many Agents are connected, and "reading"
// for a few seconds after a call, in Databases mode. Pressing it opens Home.
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { act, render, renderHook, screen, waitFor } from '../helpers/render';
import { callRow } from '../helpers/agentProposalFixture';
import { installAtelierMock, uninstallAtelierMock } from '../helpers/atelierMock';
import { agentState, liveSession, mountAgentsWorkspace, token } from '../helpers/agentsWorkspace';
import { StatusBar } from '../../src/pages/Workspace/StatusBar';
import { useAgentReading } from '../../src/features/agents/useAgentReading';
import { READING_WINDOW_MS } from '../../src/features/agents/homeModel';
import type { AgentCallSummary } from '@shared/types';

afterEach(() => {
  vi.useRealTimers();
  uninstallAtelierMock();
  vi.restoreAllMocks();
});

describe('the status bar item', () => {
  it('draws nothing without text, and its text as a button that opens Agents with Enter or a click', async () => {
    const onOpen = vi.fn();
    const user = userEvent.setup();
    const { rerender } = render(<StatusBar connection={null} agents={{ text: null, onOpen }} />);
    expect(screen.queryByTestId('status-agents')).toBeNull();
    rerender(<StatusBar connection={null} agents={{ text: '2 Agents connected', onOpen }} />);
    const item = screen.getByRole('button', { name: '2 Agents connected' });
    await user.click(item);
    expect(onOpen).toHaveBeenCalledTimes(1);
    item.focus();
    await user.keyboard('{Enter}');
    expect(onOpen).toHaveBeenCalledTimes(2);
  });
});

describe('useAgentReading', () => {
  beforeEach(() => vi.useFakeTimers());

  it('is true for the window after each call and runs the window again on the next one', () => {
    const listeners = new Set<(row: AgentCallSummary) => void>();
    installAtelierMock({ agentAccess: { onCall: (cb: (row: AgentCallSummary) => void) => (listeners.add(cb), () => listeners.delete(cb)) } as never });
    const { result, unmount } = renderHook(() => useAgentReading());
    expect(result.current).toBe(false);
    act(() => listeners.forEach((cb) => cb(callRow())));
    expect(result.current).toBe(true);
    act(() => void vi.advanceTimersByTime(READING_WINDOW_MS - 1));
    expect(result.current).toBe(true);
    // A second call inside the window moves its end.
    act(() => listeners.forEach((cb) => cb(callRow())));
    act(() => void vi.advanceTimersByTime(READING_WINDOW_MS - 1));
    expect(result.current).toBe(true);
    act(() => void vi.advanceTimersByTime(1));
    expect(result.current).toBe(false);
    unmount();
    expect(listeners.size).toBe(0);
  });
});

describe('in the Workspace', () => {
  function mount(sessions = [liveSession({ id: 's1', tokenId: 't-a' })]) {
    const listeners = new Set<(row: AgentCallSummary) => void>();
    mountAgentsWorkspace({
      state: agentState({ sessions, tokens: [token('t-a', 'laptop-claude')] }),
      overrides: { agentAccess: { onCall: (cb: (row: AgentCallSummary) => void) => (listeners.add(cb), () => listeners.delete(cb)) } as never },
    });
    return { call: () => act(() => listeners.forEach((cb) => cb(callRow()))) };
  }

  it('counts the Agents with a live session, says reading after a call, and opens Home when pressed', async () => {
    const m = mount();
    const item = await screen.findByTestId('status-agents');
    expect(item.textContent).toBe('1 Agent connected');
    m.call();
    await waitFor(() => expect(screen.getByTestId('status-agents').textContent).toBe('1 Agent connected · reading'));
    item.click();
    // Agents mode: its tab opens on Home.
    expect(await screen.findByTestId('agents-home')).toBeTruthy();
  });

  it('is absent while no Agent is connected', async () => {
    mount([]);
    await screen.findByTestId('status-bar');
    expect(screen.queryByTestId('status-agents')).toBeNull();
  });
});
