// The Agents sidebar (X30 §3): Agents by name with their live sessions and up
// to five ended ones, Show all, the tree's keys, Agent-supplied text as text,
// and the Agent row's menu.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '../helpers/render';
import { seedSessions, sessionsFake } from '../helpers/agentSessionsFake';
import { installAtelierMock, uninstallAtelierMock } from '../helpers/atelierMock';
import { agentState, liveSession, token } from '../helpers/agentsWorkspace';
import { AgentsSidebar } from '../../src/features/agents/AgentsSidebar';
import { resetProposalStore, setOpenProposals } from '../../src/features/agents/proposalStore';
import { backer, proposal } from '../helpers/agentProposalFixture';
import type { AgentAccessState, AgentSessionRow, AgentSessionsQuery } from '@shared/types';

afterEach(() => {
  uninstallAtelierMock();
  resetProposalStore();
  vi.restoreAllMocks();
});

const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();

const ended = (i: number, tokenId = 't1'): AgentSessionRow => ({
  id: `e${i}`,
  tokenId,
  tokenName: 'laptop-claude',
  clientName: `ended-client-${i}`,
  clientVersion: null,
  folder: null,
  startedAt: minutesAgo(600 + i * 10),
  endedAt: minutesAgo(590 + i * 10),
  endReason: 'client-closed',
  callCount: 3,
  refusedCount: 0,
  failedCount: 0,
  lastCallAt: null,
});

const STATE = agentState({
  tokens: [
    token('t1', 'laptop-claude'),
    token('t3', 'desktop', { lastUsedAt: minutesAgo(60 * 24 * 2) }),
    token('t2', 'cursor-work'),
  ],
  sessions: [
    liveSession({ id: 'old', tokenId: 't1', clientName: 'claude-code', folder: '~/Projects/shop-api', startedAt: minutesAgo(34) }),
    liveSession({ id: 'new', tokenId: 't1', clientName: 'claude-code', folder: null, clientVersion: '2.0.1', startedAt: minutesAgo(5) }),
  ],
  connectionRequests: [
    {
      sessionId: 'old',
      tokenName: 'laptop-claude',
      clientName: 'claude-code',
      folder: null,
      connectionId: 'c1',
      connectionName: 'Prod',
      firstAt: minutesAgo(2),
      lastAt: minutesAgo(2),
      count: 1,
      lastTool: 'find',
      database: null,
      collection: null,
      lastOutcome: 'refused',
    },
  ],
});

function mount(state: AgentAccessState = STATE, endedRows: AgentSessionRow[] = []) {
  const listSessions = vi.fn(async (q: AgentSessionsQuery) => {
    if (q.before) return [];
    // The live ones come back too, and one the state still lists as live may already be stored as ended: drawn once, as live.
    return [
      { ...ended(99, q.tokenId!), id: 'new', endedAt: null },
      { ...ended(98, q.tokenId!), id: 'old' },
      ...endedRows.filter((r) => r.tokenId === q.tokenId),
    ];
  });
  const api = installAtelierMock({ agentAccess: { listSessions } });
  const onNavigate = vi.fn();
  render(<AgentsSidebar state={state} page={null} onNavigate={onNavigate} />);
  return { api, onNavigate, listSessions };
}

const agentRow = (name: string) =>
  screen.getAllByTestId('agents-sidebar-agent').find((el) => el.getAttribute('aria-label')?.startsWith(`${name},`))!;

describe('the Agents sidebar', () => {
  it('lists Agents by name with their state, an Agent with a live session expanded', async () => {
    mount();
    const rows = screen.getAllByTestId('agents-sidebar-agent');
    expect(rows.map((r) => r.getAttribute('aria-label'))).toEqual([
      'cursor-work, never connected',
      'desktop, last seen 2d ago',
      'laptop-claude, 2 live',
    ]);
    expect(agentRow('laptop-claude').getAttribute('aria-expanded')).toBe('true');
    expect(agentRow('desktop').getAttribute('aria-expanded')).toBe('false');
    const live = screen.getAllByTestId('agents-sidebar-live-session');
    // Newest first: the one with no folder shows its client's version.
    expect(live[0]!.textContent).toContain('2.0.1 · 5 min · 0 calls');
    expect(live[1]!.textContent).toContain('shop-api · 34 min · 0 calls');
    expect(within(live[1]!).getByTestId('needs-you-badge').textContent).toBe('1');
    expect(within(live[0]!).queryByTestId('needs-you-badge')).toBeNull();
  });

  it('counts the pending Proposals a live session backs in its badge, beside its requests', () => {
    mount();
    act(() =>
      setOpenProposals([
        proposal({ id: 'p1', backers: [backer({ sessionId: 'new' })] }),
        proposal({ id: 'p2', backers: [backer({ sessionId: 'old' })] }),
        proposal({ id: 'p3', status: 'later', backers: [backer({ sessionId: 'new' })] }),
      ]),
    );
    const live = screen.getAllByTestId('agents-sidebar-live-session');
    expect(within(live[0]!).getByTestId('needs-you-badge').textContent).toBe('1');
    expect(within(live[1]!).getByTestId('needs-you-badge').textContent).toBe('2');
  });

  it('its chevron is a native button out of the Tab order, and toggles without opening the Agent', () => {
    const { onNavigate } = mount();
    const chevron = within(agentRow('laptop-claude')).getByRole('button', { name: 'Collapse laptop-claude' });
    expect(chevron.tagName).toBe('BUTTON');
    expect(chevron.tabIndex).toBe(-1);
    fireEvent.click(chevron);
    expect(agentRow('laptop-claude').getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(within(agentRow('laptop-claude')).getByRole('button', { name: 'Expand laptop-claude' }));
    expect(agentRow('laptop-claude').getAttribute('aria-expanded')).toBe('true');
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it('lists up to five ended sessions, dimmed, and Show all when there are more', async () => {
    const { onNavigate, listSessions } = mount(STATE, [0, 1, 2, 3, 4, 5].map((i) => ended(i)));
    await waitFor(() => expect(screen.getAllByTestId('agents-sidebar-ended-session')).toHaveLength(5));
    expect(screen.getAllByTestId('agents-sidebar-ended-session')[0]!.textContent).toMatch(/ended · (today|yesterday|\w{3} \d+) \d\d:\d\d–\d\d:\d\d/);
    expect(screen.getAllByTestId('agents-sidebar-ended-session')[0]!.style.opacity).toBe('0.62');
    expect(listSessions).toHaveBeenCalledWith(expect.objectContaining({ tokenId: 't1', includeEnded: true }));
    // The stored list's copy of a live session is drawn once, as live.
    expect(screen.getAllByTestId('agents-sidebar-live-session')).toHaveLength(2);
    fireEvent.click(screen.getByTestId('sidebar-show-all'));
    expect(onNavigate).toHaveBeenCalledWith({ kind: 'agent', tokenId: 't1' });
  });

  it('has no Show all with five or fewer ended sessions', async () => {
    mount(STATE, [0, 1, 2, 3, 4].map((i) => ended(i)));
    await waitFor(() => expect(screen.getAllByTestId('agents-sidebar-ended-session')).toHaveLength(5));
    expect(screen.queryByTestId('sidebar-show-all')).toBeNull();
  });

  it('shows only Home and Connect an Agent with no Agent yet', () => {
    const { onNavigate } = mount(agentState());
    expect(screen.getByTestId('agents-sidebar-home')).toBeTruthy();
    expect(screen.queryByRole('tree')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Setup & capabilities' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Connect an Agent' }));
    expect(onNavigate).toHaveBeenCalledWith({ kind: 'connect' });
    fireEvent.click(screen.getByTestId('agents-sidebar-home'));
    expect(onNavigate).toHaveBeenCalledWith({ kind: 'home' });
  });

  it('opens Setup & capabilities from the gear', () => {
    const { onNavigate } = mount();
    fireEvent.click(screen.getByRole('button', { name: 'Setup & capabilities' }));
    expect(onNavigate).toHaveBeenCalledWith({ kind: 'setup' });
  });

  it('moves with the navigator keys: arrows, Right and Left expand and collapse, Enter opens', async () => {
    const { onNavigate } = mount();
    const tree = screen.getByRole('tree');
    const items = () => within(tree).getAllByRole('treeitem');
    expect(items().filter((i) => i.tabIndex === 0)).toHaveLength(1);
    const desktop = agentRow('desktop');
    desktop.focus();
    fireEvent.keyDown(desktop, { key: 'ArrowRight' });
    await waitFor(() => expect(agentRow('desktop').getAttribute('aria-expanded')).toBe('true'));
    fireEvent.keyDown(agentRow('desktop'), { key: 'ArrowLeft' });
    await waitFor(() => expect(agentRow('desktop').getAttribute('aria-expanded')).toBe('false'));

    const laptop = agentRow('laptop-claude');
    laptop.focus();
    fireEvent.keyDown(laptop, { key: 'ArrowRight' });
    const firstSession = screen.getAllByTestId('agents-sidebar-live-session')[0]!;
    expect(document.activeElement).toBe(firstSession);
    expect(firstSession.tabIndex).toBe(0);
    fireEvent.keyDown(firstSession, { key: 'Enter' });
    expect(onNavigate).toHaveBeenCalledWith(expect.objectContaining({ kind: 'session', sessionId: 'new', agentName: 'laptop-claude' }));
    fireEvent.keyDown(firstSession, { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(agentRow('laptop-claude'));
    fireEvent.keyDown(agentRow('laptop-claude'), { key: 'ArrowLeft' });
    await waitFor(() => expect(screen.queryAllByTestId('agents-sidebar-live-session')).toHaveLength(0));
    fireEvent.keyDown(agentRow('laptop-claude'), { key: 'ArrowUp' });
    expect(document.activeElement).toBe(agentRow('desktop'));
    fireEvent.keyDown(agentRow('desktop'), { key: 'Home' });
    expect(document.activeElement).toBe(agentRow('cursor-work'));
    fireEvent.keyDown(agentRow('cursor-work'), { key: 'End' });
    expect(document.activeElement).toBe(agentRow('laptop-claude'));
    fireEvent.keyDown(agentRow('laptop-claude'), { key: 'Enter' });
    expect(onNavigate).toHaveBeenLastCalledWith({ kind: 'agent', tokenId: 't1' });
  });

  it('renders a hostile client name and folder as text, cut, with the whole value in the tooltip', () => {
    const hostile = `<img src=x onerror="alert(1)">${'x'.repeat(300)}`;
    installAtelierMock();
    const { container } = render(
      <AgentsSidebar
        state={agentState({
          tokens: [token('t1', '<b>agent</b>')],
          sessions: [liveSession({ id: 's1', tokenId: 't1', clientName: hostile, folder: `/tmp/<script>x</script>` })],
        })}
        page={null}
        onNavigate={() => {}}
      />,
    );
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('b')).toBeNull();
    const name = screen.getByText(hostile);
    expect(name.textContent).toBe(hostile);
    expect(name.style.textOverflow).toBe('ellipsis');
    // The row's tooltip holds the client, the whole folder and the short id, as text.
    const row = screen.getByTestId('agents-sidebar-live-session');
    expect(row.title).toBe(`${hostile} 2.0.1\n/tmp/<script>x</script>\ns1`);
    expect(screen.getByText('<b>agent</b>')).toBeTruthy();
  });

  it('marks the row the Agents tab shows', () => {
    installAtelierMock();
    render(<AgentsSidebar state={STATE} page={{ kind: 'session', sessionId: 'old' }} onNavigate={() => {}} />);
    const selected = screen.getAllByRole('treeitem').filter((i) => i.getAttribute('aria-selected') === 'true');
    expect(selected).toHaveLength(1);
    expect(selected[0]!.textContent).toContain('shop-api');
  });
});

describe('the Agents sidebar over many sessions', () => {
  afterEach(() => vi.useRealTimers());

  it('adds the call count to a live row and an ended row, names an ended row by its folder, and carries the tooltip', async () => {
    const endedRow: AgentSessionRow = { ...ended(1), id: 'e-shop', clientName: 'cursor', clientVersion: '0.9', folder: '~/Projects/shop-api', callCount: 12 };
    const state = agentState({
      tokens: [token('t1', 'laptop-claude', { sessionCount: 3 })],
      sessions: [liveSession({ id: 'l1', tokenId: 't1', folder: '~/Projects/billing', callCount: 12, startedAt: minutesAgo(34) })],
    });
    installAtelierMock({ agentAccess: { listSessions: sessionsFake([endedRow]).listSessions } });
    render(<AgentsSidebar state={state} page={null} onNavigate={() => {}} />);
    expect(screen.getByTestId('agents-sidebar-live-session').textContent).toContain('billing · 34 min · 12 calls');
    const row = (await screen.findAllByTestId('agents-sidebar-ended-session'))[0]!;
    expect(row.textContent).toContain('shop-api');
    expect(row.textContent).toMatch(/ended · (today|yesterday|\w{3} \d+) \d\d:\d\d–\d\d:\d\d · 12 calls/);
    expect(row.title).toBe('cursor 0.9\n~/Projects/shop-api\ne-shop');
  });

  it('marks a session with refused or failed calls in its tint, labelled for a screen reader', async () => {
    const rows: AgentSessionRow[] = [
      { ...ended(1), id: 'e-ref', refusedCount: 2 },
      { ...ended(2), id: 'e-fail', failedCount: 1 },
      { ...ended(3), id: 'e-both', refusedCount: 1, failedCount: 1 },
      { ...ended(4), id: 'e-none' },
    ];
    installAtelierMock({ agentAccess: { listSessions: sessionsFake(rows).listSessions } });
    const state = agentState({
      tokens: [token('t1', 'laptop-claude')],
      sessions: [liveSession({ id: 'l1', tokenId: 't1', failedCount: 2 })],
    });
    render(<AgentsSidebar state={state} page={null} onNavigate={() => {}} />);
    const items = await screen.findAllByTestId('agents-sidebar-ended-session');
    expect(items).toHaveLength(4);
    const labels = (el: HTMLElement) => within(el).queryAllByRole('img').map((i) => i.getAttribute('aria-label'));
    const byId = (id: string) => items.find((el) => el.title.endsWith(id))!;
    expect(labels(byId('e-ref'))).toEqual(['has refused calls']);
    expect(labels(byId('e-fail'))).toEqual(['has failed calls']);
    expect(labels(byId('e-both'))).toEqual(['has refused calls', 'has failed calls']);
    expect(labels(byId('e-none'))).toEqual([]);
    expect(labels(screen.getByTestId('agents-sidebar-live-session'))).toEqual(['has failed calls']);
  });

  it('puts the markers in the accessible name of a session row, which hides the dots inside it', async () => {
    const rows: AgentSessionRow[] = [
      { ...ended(1), id: 'e-both', refusedCount: 1, failedCount: 1 },
      { ...ended(2), id: 'e-none' },
    ];
    installAtelierMock({ agentAccess: { listSessions: sessionsFake(rows).listSessions } });
    const state = agentState({ tokens: [token('t1', 'laptop-claude')], sessions: [liveSession({ id: 'l1', tokenId: 't1', failedCount: 2 })] });
    render(<AgentsSidebar state={state} page={null} onNavigate={() => {}} />);
    const items = await screen.findAllByTestId('agents-sidebar-ended-session');
    const name = (id: string) => items.find((el) => el.title.endsWith(id))!.getAttribute('aria-label')!;
    expect(name('e-both')).toMatch(/^ended-client-1, ended, .*, has refused calls, has failed calls$/);
    expect(name('e-none')).toMatch(/^ended-client-2, ended, [^,]*$/);
    expect(name('e-none')).not.toContain('has ');
    expect(screen.getByTestId('agents-sidebar-live-session').getAttribute('aria-label')).toMatch(/, live, .*, has failed calls$/);
    expect(screen.getByRole('treeitem', { name: /has refused calls, has failed calls$/ })).toBe(items.find((el) => el.title.endsWith('e-both')));
  });

  it('offers Retry when the first read of an Agent failed, and reads again from it, by click or key', async () => {
    const fake = sessionsFake([{ ...ended(1), id: 'e-one' }]);
    fake.listSessions.mockRejectedValueOnce(new Error('boom'));
    installAtelierMock({ agentAccess: { listSessions: fake.listSessions } });
    render(<AgentsSidebar state={agentState({ tokens: [token('t1', 'laptop-claude')], sessions: [liveSession({ id: 'l1', tokenId: 't1' })] })} page={null} onNavigate={() => {}} />);
    const retry = await screen.findByTestId('sidebar-ended-retry');
    expect(retry.getAttribute('role')).toBe('treeitem');
    // What is read out is what is drawn.
    expect(retry.textContent).toBe('Could not load sessions · Retry');
    expect(screen.getByRole('treeitem', { name: 'Could not load sessions · Retry' })).toBe(retry);
    expect(screen.queryAllByTestId('agents-sidebar-ended-session')).toHaveLength(0);
    fake.listSessions.mockRejectedValueOnce(new Error('boom again'));
    fireEvent.keyDown(retry, { key: 'Enter' });
    await waitFor(() => expect(fake.listSessions).toHaveBeenCalledTimes(2));
    expect(await screen.findByTestId('sidebar-ended-retry')).toBeTruthy();
    fireEvent.click(screen.getByTestId('sidebar-ended-retry'));
    await waitFor(() => expect(screen.getAllByTestId('agents-sidebar-ended-session')).toHaveLength(1));
    expect(screen.queryByTestId('sidebar-ended-retry')).toBeNull();
  });

  it('does not let a read that failed after its Agent collapsed flash Retry when it is expanded again', async () => {
    const fake = sessionsFake([{ ...ended(1), id: 'e-one' }]);
    let failFirst: (e: Error) => void = () => {};
    fake.listSessions.mockImplementationOnce(() => new Promise<AgentSessionRow[]>((_, reject) => (failFirst = reject)));
    installAtelierMock({ agentAccess: { listSessions: fake.listSessions } });
    render(<AgentsSidebar state={agentState({ tokens: [token('t1', 'laptop-claude')], sessions: [liveSession({ id: 'l1', tokenId: 't1' })] })} page={null} onNavigate={() => {}} />);
    await waitFor(() => expect(fake.listSessions).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: 'Collapse laptop-claude' }));
    // It fails while the Agent is collapsed; the read on expanding is held.
    await act(async () => failFirst(new Error('late')));
    fake.listSessions.mockImplementationOnce(() => new Promise<AgentSessionRow[]>(() => {}));
    fireEvent.click(screen.getByRole('button', { name: 'Expand laptop-claude' }));
    await waitFor(() => expect(fake.listSessions).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId('sidebar-ended-retry')).toBeNull();
  });

  it('does not offer Retry for an Agent that is collapsed, and reads it afresh when expanded again', async () => {
    const fake = sessionsFake([{ ...ended(1), id: 'e-one' }]);
    fake.listSessions.mockRejectedValueOnce(new Error('boom'));
    installAtelierMock({ agentAccess: { listSessions: fake.listSessions } });
    render(<AgentsSidebar state={agentState({ tokens: [token('t1', 'laptop-claude')], sessions: [liveSession({ id: 'l1', tokenId: 't1' })] })} page={null} onNavigate={() => {}} />);
    await screen.findByTestId('sidebar-ended-retry');
    fireEvent.click(screen.getByRole('button', { name: 'Collapse laptop-claude' }));
    expect(screen.queryByTestId('sidebar-ended-retry')).toBeNull();
    // The read on expanding is still out: the old failure is not shown meanwhile.
    let answer: (rows: AgentSessionRow[]) => void = () => {};
    fake.listSessions.mockImplementationOnce(() => new Promise<AgentSessionRow[]>((resolve) => (answer = resolve)));
    fireEvent.click(screen.getByRole('button', { name: 'Expand laptop-claude' }));
    await waitFor(() => expect(fake.listSessions).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId('sidebar-ended-retry')).toBeNull();
    await act(async () => answer([{ ...ended(1), id: 'e-one' }]));
    await waitFor(() => expect(screen.getAllByTestId('agents-sidebar-ended-session')).toHaveLength(1));
    expect(screen.queryByTestId('sidebar-ended-retry')).toBeNull();
  });

  it('reads ended sessions with hideEmpty, lists none that has no call, and shows Show all with the Agent\'s session count', async () => {
    // 200 sessions, 8 with calls: the rest ended empty. The sidebar lists five and reads on for Show all.
    const rows = seedSessions(200, (i) => ({ id: `x${String(i).padStart(3, '0')}`, callCount: i % 25 === 0 ? 4 : 0 }));
    const fake = sessionsFake(rows);
    installAtelierMock({ agentAccess: { listSessions: fake.listSessions } });
    const onNavigate = vi.fn();
    render(
      <AgentsSidebar
        state={agentState({ tokens: [token('t1', 'laptop-claude', { sessionCount: 200, emptySessionCount: 192 })], sessions: [liveSession({ id: 'l1', tokenId: 't1' })] })}
        page={null}
        onNavigate={onNavigate}
      />,
    );
    await waitFor(() => expect(screen.getAllByTestId('agents-sidebar-ended-session')).toHaveLength(5));
    expect(fake.queries.every((q) => q.hideEmpty === true && q.tokenId === 't1')).toBe(true);
    expect(screen.getByTestId('sidebar-show-all').textContent).toBe('Show all (200)');
    fireEvent.click(screen.getByTestId('sidebar-show-all'));
    expect(onNavigate).toHaveBeenCalledWith({ kind: 'agent', tokenId: 't1' });
  });

  it('does not list an ended session with no call even when a read returns one', async () => {
    const rows = [{ ...ended(1), id: 'empty', callCount: 0 }, { ...ended(2), id: 'full', callCount: 2 }];
    installAtelierMock({ agentAccess: { listSessions: vi.fn(async () => rows) } });
    render(<AgentsSidebar state={agentState({ tokens: [token('t1', 'laptop-claude')], sessions: [liveSession({ id: 'l1', tokenId: 't1' })] })} page={null} onNavigate={() => {}} />);
    await waitFor(() => expect(screen.getAllByTestId('agents-sidebar-ended-session')).toHaveLength(1));
    expect(screen.getByTestId('agents-sidebar-ended-session').title).toContain('full');
  });

  it('lists a session that comes on two pages once, with its newer counts', async () => {
    const pages: AgentSessionRow[][] = [
      [0, 1, 2, 3, 4].map((i) => ({ ...ended(i), callCount: 3 })),
      [{ ...ended(4), callCount: 9 }, ended(5), ended(6)],
    ];
    let n = 0;
    installAtelierMock({ agentAccess: { listSessions: vi.fn(async () => pages[n++] ?? []) } });
    render(<AgentsSidebar state={agentState({ tokens: [token('t1', 'laptop-claude', { sessionCount: 7 })], sessions: [liveSession({ id: 'l1', tokenId: 't1' })] })} page={null} onNavigate={() => {}} />);
    await waitFor(() => expect(screen.getByTestId('sidebar-show-all')).toBeTruthy());
    const rows = screen.getAllByTestId('agents-sidebar-ended-session');
    expect(rows).toHaveLength(5);
    expect(rows.filter((r) => r.title.endsWith('e4'))).toHaveLength(1);
    expect(rows.find((r) => r.title.endsWith('e4'))!.textContent).toContain('9 calls');
  });

  describe('a session event', () => {
    const two = (live: Array<[string, string]>) =>
      agentState({
        tokens: [token('t1', 'alpha'), token('t2', 'beta')],
        sessions: live.map(([id, tokenId]) => liveSession({ id, tokenId })),
      });
    const reads = (fake: ReturnType<typeof sessionsFake>, tokenId: string) => fake.queries.filter((q) => q.tokenId === tokenId).length;

    function mountTwo() {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const fake = sessionsFake([]);
      installAtelierMock({ agentAccess: { listSessions: fake.listSessions } });
      const view = render(<AgentsSidebar state={two([['a1', 't1'], ['b1', 't2']])} page={null} onNavigate={() => {}} />);
      return { fake, rerender: (live: Array<[string, string]>) => view.rerender(<AgentsSidebar state={two(live)} page={null} onNavigate={() => {}} />) };
    }
    const advance = (ms: number) =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });

    it('re-reads only its Agent', async () => {
      const m = mountTwo();
      await waitFor(() => expect(reads(m.fake, 't1')).toBeGreaterThan(0));
      await waitFor(() => expect(reads(m.fake, 't2')).toBeGreaterThan(0));
      const [a, b] = [reads(m.fake, 't1'), reads(m.fake, 't2')];
      m.rerender([['a1', 't1'], ['a2', 't1'], ['b1', 't2']]);
      await advance(600);
      expect(reads(m.fake, 't1')).toBe(a + 1);
      expect(reads(m.fake, 't2')).toBe(b);
    });

    it('reads at most once per 500 ms however many sessions open or close', async () => {
      const m = mountTwo();
      await waitFor(() => expect(reads(m.fake, 't1')).toBeGreaterThan(0));
      const a = reads(m.fake, 't1');
      m.rerender([['a1', 't1'], ['a2', 't1'], ['b1', 't2']]);
      await advance(100);
      m.rerender([['a1', 't1'], ['a2', 't1'], ['a3', 't1'], ['b1', 't2']]);
      await advance(100);
      m.rerender([['a3', 't1'], ['b1', 't2']]);
      await advance(200);
      expect(reads(m.fake, 't1')).toBe(a);
      await advance(200);
      expect(reads(m.fake, 't1')).toBe(a + 1);
      // A new change after the window opens a new one.
      m.rerender([['a4', 't1'], ['b1', 't2']]);
      await advance(600);
      expect(reads(m.fake, 't1')).toBe(a + 2);
    });

    it("re-reads an Agent whose stored sessions were cleared, though its live set did not change", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const fake = sessionsFake([]);
      installAtelierMock({ agentAccess: { listSessions: fake.listSessions } });
      const withCount = (count: number) => agentState({ tokens: [token('t1', 'alpha', { sessionCount: count }), token('t2', 'beta')], sessions: [liveSession({ id: 'a1', tokenId: 't1' })] });
      const view = render(<AgentsSidebar state={withCount(30)} page={null} onNavigate={() => {}} />);
      await waitFor(() => expect(reads(fake, 't1')).toBeGreaterThan(0));
      const a = reads(fake, 't1');
      view.rerender(<AgentsSidebar state={withCount(3)} page={null} onNavigate={() => {}} />);
      await advance(600);
      expect(reads(fake, 't1')).toBe(a + 1);
    });

    it('does not read an Agent collapsed while its change waited, and reads it when it is expanded again', async () => {
      const m = mountTwo();
      await waitFor(() => expect(reads(m.fake, 't1')).toBeGreaterThan(0));
      const a = reads(m.fake, 't1');
      m.rerender([['a1', 't1'], ['a2', 't1'], ['b1', 't2']]);
      await advance(100);
      fireEvent.click(screen.getByRole('button', { name: 'Collapse alpha' }));
      await advance(600);
      expect(reads(m.fake, 't1')).toBe(a);
      fireEvent.click(screen.getByRole('button', { name: 'Expand alpha' }));
      await advance(50);
      expect(reads(m.fake, 't1')).toBe(a + 1);
    });

    it('reads an Agent that is just expanded at once, not after the window', async () => {
      const m = mountTwo();
      await waitFor(() => expect(reads(m.fake, 't1')).toBeGreaterThan(0));
      fireEvent.click(screen.getByRole('button', { name: 'Collapse alpha' }));
      const before = reads(m.fake, 't1');
      fireEvent.click(screen.getByRole('button', { name: 'Expand alpha' }));
      // Well inside the 500 ms window.
      await advance(50);
      expect(reads(m.fake, 't1')).toBe(before + 1);
    });
  });
});

describe("an Agent row's menu", () => {
  const openMenu = async (name: string) => {
    fireEvent.click(screen.getByRole('button', { name: `Actions for ${name}` }));
    return screen.findByRole('menu');
  };

  it('renames after the dialog, 1 to 64 characters, without opening the Agent page', async () => {
    const renameToken = vi.fn(async ({ id, name }: { id: string; name: string }) => ({ id, name, createdAt: '', sessionCount: 0, emptySessionCount: 0 }));
    installAtelierMock({ agentAccess: { renameToken } });
    const onNavigate = vi.fn();
    render(<AgentsSidebar state={STATE} page={null} onNavigate={onNavigate} />);
    fireEvent.click(within(await openMenu('desktop')).getByRole('menuitem', { name: 'Rename…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Rename “desktop”' });
    const input = within(dialog).getByLabelText('Agent name');
    fireEvent.change(input, { target: { value: '   ' } });
    expect((within(dialog).getByRole('button', { name: 'Rename' }) as HTMLButtonElement).disabled).toBe(true);
    expect(input.getAttribute('maxlength')).toBe('64');
    fireEvent.change(input, { target: { value: ' home-desktop ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Rename' }));
    await waitFor(() => expect(renameToken).toHaveBeenCalledWith({ id: 't3', name: 'home-desktop' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it('copies the setup again for the chosen client', async () => {
    const copySetup = vi.fn(async ({ id }: { id: string }) => ({ tokenId: id, copiedAt: new Date().toISOString() }));
    installAtelierMock({ agentAccess: { copySetup } });
    render(<AgentsSidebar state={STATE} page={null} onNavigate={() => {}} />);
    fireEvent.click(within(await openMenu('cursor-work')).getByRole('menuitem', { name: 'Copy setup again…' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Client'), { target: { value: 'cursor' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Copy setup' }));
    await waitFor(() => expect(copySetup).toHaveBeenCalledWith({ id: 't2', client: 'cursor' }));
    expect(await screen.findByText('Cursor setup copied')).toBeTruthy();
  });

  it('revokes only after the app confirm', async () => {
    const revokeToken = vi.fn(async () => ({ ok: true as const }));
    installAtelierMock({ agentAccess: { revokeToken } });
    render(<AgentsSidebar state={STATE} page={null} onNavigate={() => {}} />);
    fireEvent.click(within(await openMenu('laptop-claude')).getByRole('menuitem', { name: 'Revoke…' }));
    const confirm = await screen.findByRole('dialog', { name: 'Revoke “laptop-claude”?' });
    fireEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(revokeToken).not.toHaveBeenCalled();
    fireEvent.click(within(await openMenu('laptop-claude')).getByRole('menuitem', { name: 'Revoke…' }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Revoke “laptop-claude”?' })).getByRole('button', { name: 'Revoke' }));
    await waitFor(() => expect(revokeToken).toHaveBeenCalledWith({ id: 't1' }));
  });
});
