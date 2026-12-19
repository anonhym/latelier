// X30 §5.2: a session page — identity and where each value comes from, the
// Connections reached, Needs you for the session, and its Activity, live.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '../helpers/render';
import { installAtelierMock, uninstallAtelierMock } from '../helpers/atelierMock';
import { agentState, liveSession, token } from '../helpers/agentsWorkspace';
import { callRow, proposal } from '../helpers/agentProposalFixture';
import { SessionPage } from '../../src/features/agents/SessionPage';
import { resetProposalStore, setOpenProposals } from '../../src/features/agents/proposalStore';
import type { AgentAccessState, AgentCallRow, AgentCallSummary, AgentCallsQuery, AgentSessionReach, AgentSessionRow } from '@shared/types';
import type { AgentsPage } from '../../src/features/agents/agentsPage';
import type { QuerySeed } from '../../src/features/agents/activityRow';
import { outcomeKind } from '../../src/features/agents/outcomeClass';

afterEach(() => {
  uninstallAtelierMock();
  resetProposalStore();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const ago = (m: number) => new Date(Date.now() - m * 60_000).toISOString();

const LIVE = liveSession({ id: 's1', callCount: 3, refusedCount: 1, clientName: 'claude-code', clientVersion: '2.0.1', folder: '~/Projects/shop-api' });
const STATE = agentState({ sessions: [LIVE], sessionCount: 1, tokens: [token('t1', 'laptop-claude')] });

const storedRow = (over: Partial<AgentSessionRow> = {}): AgentSessionRow => ({
  id: 's1',
  tokenId: 't1',
  tokenName: 'laptop-claude',
  clientName: 'claude-code',
  clientVersion: '2.0.1',
  folder: '~/Projects/shop-api',
  startedAt: ago(60),
  endedAt: ago(10),
  endReason: 'client-closed',
  callCount: 3,
  refusedCount: 1,
  failedCount: 0,
  lastCallAt: ago(12),
  ...over,
});

function mount(
  opts: {
    state?: AgentAccessState;
    calls?: AgentCallRow[];
    /** What `getSession` knows, by id. */
    stored?: AgentSessionRow[];
    olderId?: string | null;
    newerId?: string | null;
    /** What `sessionReached` answers. */
    reach?: AgentSessionReach[];
    pageOver?: Partial<Extract<AgentsPage, { kind: 'session' }>>;
    proposalId?: string;
    /** Pages the calls by `limit` and `before`, as main does. */
    paged?: boolean;
  } = {},
) {
  const listeners = new Set<(c: AgentCallSummary) => void>();
  const queries: AgentCallsQuery[] = [];
  const calls = opts.calls ?? [];
  const listCalls = vi.fn(async (q: AgentCallsQuery) => {
    queries.push(q);
    if (opts.paged) {
      const newestFirst = [...calls].sort((a, b) => b.ts.localeCompare(a.ts) || b.id.localeCompare(a.id));
      const b = q.before;
      const older = b ? newestFirst.filter((c) => c.ts < b.ts || (c.ts === b.ts && c.id < b.id)) : newestFirst;
      return older.slice(0, q.limit);
    }
    if (q.before) return [];
    return calls.filter((c) => (q.outcome === 'refused' || q.outcome === 'failed' ? outcomeKind(c.outcome) === q.outcome : true));
  });
  const endSession = vi.fn(async () => ({ ok: true as const }));
  const revokeToken = vi.fn(async () => ({ ok: true as const }));
  const dismissRequest = vi.fn(async () => ({ ok: true as const }));
  const openQueryRequest = vi.fn(async () => ({ kind: 'find' as const, connectionId: 'c1', database: 'shop', collection: 'orders', request: '{}' }));
  const getSession = vi.fn(async ({ id }: { id: string }) => {
    const hit = (opts.stored ?? []).find((r) => r.id === id);
    return hit ? { session: hit, olderId: opts.olderId ?? null, newerId: opts.newerId ?? null } : null;
  });
  const sessionReached = vi.fn(async (input: { sessionId: string }) => (input.sessionId ? (opts.reach ?? []) : []));
  const onNavigate = vi.fn<(p: AgentsPage) => void>();
  installAtelierMock({
    agentProposals: {
      check: async () => ({ kind: 'sampled' as const, sampled: 3, resolved: 3, sourceCollection: 'orders', sourceField: 'customerId', targetCollection: 'customers', targetField: '_id' }),
    },
    agentAccess: {
      listCalls,
      getSession,
      sessionReached,
      endSession,
      revokeToken,
      dismissRequest,
      openQueryRequest,
      onCall: (cb) => {
        listeners.add(cb);
        return () => listeners.delete(cb);
      },
    },
  });
  const openConnection = vi.fn();
  const onOpenQuery = vi.fn<(seed: QuerySeed) => void>();
  render(
    <SessionPage
      page={{ kind: 'session', sessionId: 's1', tokenId: 't1', ...(opts.proposalId ? { proposalId: opts.proposalId } : {}), ...(opts.pageOver ?? {}) }}
      state={opts.state ?? STATE}
      openConnection={openConnection}
      onOpenQuery={onOpenQuery}
      onNavigate={onNavigate}
    />,
  );
  return {
    getSession,
    sessionReached,
    onNavigate,
    listCalls,
    queries,
    endSession,
    revokeToken,
    dismissRequest,
    openConnection,
    onOpenQuery,
    push: (c: AgentCallSummary) => act(() => listeners.forEach((l) => l(c))),
  };
}

describe('the session page', () => {
  it("lists this session's Query requests under Needs you, and Open fills a tab from there (X30 §20.2)", async () => {
    const query = (id: string, sessionId: string) => ({
      id,
      sessionId,
      tokenName: 'laptop-claude',
      clientName: 'claude-code',
      folder: null,
      connectionId: 'c1',
      connectionName: 'Shop',
      database: 'shop',
      collection: id === 'mine' ? 'orders' : 'users',
      kind: 'find' as const,
      reason: null,
      createdAt: ago(1),
    });
    const m = mount({ state: { ...STATE, queryRequests: [query('mine', 's1'), query('theirs', 's2')] } });
    const rows = await screen.findAllByTestId('needs-you-query');
    expect(rows.map((r) => r.dataset.requestId)).toEqual(['mine']);
    fireEvent.click(within(rows[0]!).getByRole('button', { name: /^Open: / }));
    await waitFor(() => expect(m.onOpenQuery).toHaveBeenCalledWith(expect.objectContaining({ kind: 'find', collection: 'orders' })));
  });

  it('shows each identity value with where it comes from', async () => {
    mount();
    const identity = await screen.findByTestId('session-identity');
    expect(within(identity).getByRole('heading', { level: 1 }).textContent).toBe('laptop-claude');
    expect(identity.textContent).toContain('your name for this token, checked at connect');
    expect(identity.textContent).toContain('claude-code 2.0.1');
    expect(identity.textContent).toContain('as the client reports it');
    expect(identity.textContent).toContain('~/Projects/shop-api');
    expect(identity.textContent).toContain('reported by the bridge');
    expect(screen.getByTestId('session-when').textContent).toMatch(/^s1 · connected .* · live$/);
    expect(screen.getByTestId('session-counts').textContent).toBe('3 calls · 1 refused · 0 failed');
    // The refused part takes the warning style once it is non-zero, the failed part stays plain at zero.
    expect(screen.getByTestId('session-refused').dataset.tone).toBe('warn');
    expect(screen.getByTestId('session-failed').dataset.tone).toBe('neutral');
  });

  it('reads the failed count in the error style, apart from the refused one', async () => {
    mount({ state: agentState({ sessions: [liveSession({ id: 's1', callCount: 5, refusedCount: 0, failedCount: 2 })], tokens: [token('t1', 'laptop-claude')] }) });
    await screen.findByTestId('session-identity');
    expect(screen.getByTestId('session-counts').textContent).toBe('5 calls · 0 refused · 2 failed');
    expect(screen.getByTestId('session-refused').dataset.tone).toBe('neutral');
    expect(screen.getByTestId('session-failed').dataset.tone).toBe('error');
  });

  it('reads a folder the bridge did not report as not reported, with no source note', async () => {
    mount({ state: agentState({ sessions: [{ ...LIVE, folder: null }], tokens: [token('t1', 'laptop-claude')] }) });
    const identity = await screen.findByTestId('session-identity');
    expect(identity.textContent).toContain('not reported');
    expect(identity.textContent).not.toContain('reported by the bridge');
  });

  it('pills each Connection reached from one session-reached call, a refused one in words and the warning style, a failed one in the error style', async () => {
    const reach = (over: Partial<AgentSessionReach>): AgentSessionReach => ({
      connectionId: 'c',
      connectionName: 'X',
      calls: 1,
      refused: 0,
      failed: 0,
      lastAt: ago(1),
      lastProblem: null,
      ...over,
    });
    const m = mount({
      reach: [
        reach({ connectionId: 'c-local', connectionName: 'Local dev', calls: 4 }),
        reach({ connectionId: 'c-shop', connectionName: 'Shop (prod)', calls: 1, refused: 1, lastProblem: 'NOT_OPEN' }),
        reach({ connectionId: 'c-arch', connectionName: 'Archive', calls: 2, failed: 2, lastProblem: 'TIMEOUT' }),
      ],
    });
    await waitFor(() => expect(screen.getAllByTestId('session-reached')).toHaveLength(3));
    const pills = screen.getAllByTestId('session-reached');
    expect(pills.map((p) => [p.textContent, p.dataset.tone])).toEqual([
      ['Archive · failed, timed out', 'error'],
      ['Local dev', 'ok'],
      ['Shop (prod) · refused, not open', 'warn'],
    ]);
    // One grouped read, not a scan of the session's calls.
    expect(m.sessionReached).toHaveBeenCalledTimes(1);
    expect(m.sessionReached).toHaveBeenCalledWith({ sessionId: 's1' });
    expect(m.queries.every((q) => q.limit <= 50)).toBe(true);
  });

  it('draws a Reached pill that goes somewhere as a native button with its own keyboard focus outline', async () => {
    mount({ reach: [{ connectionId: 'c-local', connectionName: 'Local dev', calls: 4, refused: 0, failed: 0, lastAt: ago(1), lastProblem: null }] });
    const pill = await screen.findByRole('button', { name: 'Local dev' });
    expect(pill.tagName).toBe('BUTTON');
    // The outline is a `:focus-visible` rule in index.css under this class: an inline style cannot express it.
    expect(pill.classList.contains('agents-pill-button')).toBe(true);
    expect(readFileSync(resolve(__dirname, '../../src/index.css'), 'utf8')).toMatch(/\.agents-pill-button:focus-visible\s*\{[^}]*outline:\s*2px solid/);
  });

  it('opens All activity for this session and that Connection from a Reached pill, by mouse or keyboard', async () => {
    const m = mount({
      reach: [
        { connectionId: 'c-local', connectionName: 'Local dev', calls: 4, refused: 0, failed: 0, lastAt: ago(1), lastProblem: null },
        { connectionId: 'c-shop', connectionName: 'Shop (prod)', calls: 1, refused: 1, failed: 0, lastAt: ago(1), lastProblem: 'NOT_OPEN' },
      ],
    });
    const local = await screen.findByRole('button', { name: 'Local dev' });
    // A native button: reachable by Tab, opened by Enter or Space.
    expect(local.tagName).toBe('BUTTON');
    expect(local.getAttribute('tabindex')).toBeNull();
    fireEvent.click(local);
    expect(m.onNavigate).toHaveBeenLastCalledWith({ kind: 'activity', sessionId: 's1', connectionId: 'c-local' });
    fireEvent.click(screen.getByRole('button', { name: 'Shop (prod) · refused, not open' }));
    expect(m.onNavigate).toHaveBeenLastCalledWith({ kind: 'activity', sessionId: 's1', connectionId: 'c-shop' });
    expect(m.onNavigate.mock.calls.filter(([p]) => p.kind === 'activity')).toHaveLength(2);
  });

  it('hands the tab the Agent of a session opened by its id alone, so the Agent crumb links', async () => {
    const stored = storedRow();
    const m = mount({
      state: agentState({ tokens: [token('t1', 'laptop-claude')] }),
      stored: [stored],
      pageOver: { tokenId: undefined, agentName: 'laptop-claude', where: 'shop-api', startedAt: stored.startedAt },
    });
    await waitFor(() => expect(m.onNavigate).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 's1', tokenId: 't1' })));
  });

  it('reads the Reached Connections again once, 500 ms after calls of this session, and not for another session', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const m = mount();
    await waitFor(() => expect(m.sessionReached).toHaveBeenCalledTimes(1));
    m.push({ ...callRow({ id: 'o1' }), sessionId: 'other' } as AgentCallSummary);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(700);
    });
    expect(m.sessionReached).toHaveBeenCalledTimes(1);
    m.push(callRow({ id: 'k1' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    m.push(callRow({ id: 'k2' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(m.sessionReached).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(m.sessionReached).toHaveBeenCalledTimes(2);
  });

  it('keeps the newer Reached Connections when an older read answers last, and ignores an older failure', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const reach = (name: string): AgentSessionReach => ({ connectionId: `c-${name}`, connectionName: name, calls: 1, refused: 0, failed: 0, lastAt: ago(1), lastProblem: null });
    const m = mount({ reach: [reach('Newer')] });
    await waitFor(() => expect(screen.getAllByTestId('session-reached')).toHaveLength(1));
    // The read a call starts is slow; a second call starts a faster one that answers first.
    const slow: Array<{ settle: (r: AgentSessionReach[]) => void; fail: (e: Error) => void }> = [];
    m.sessionReached.mockImplementationOnce(() => new Promise<AgentSessionReach[]>((settle, fail) => slow.push({ settle, fail })));
    m.push(callRow({ id: 'k1' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(slow).toHaveLength(1);
    m.sessionReached.mockImplementationOnce(async () => [reach('Newest')]);
    m.push(callRow({ id: 'k2' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    await waitFor(() => expect(screen.getByTestId('session-reached').textContent).toBe('Newest'));
    await act(async () => slow[0]!.settle([reach('Stale')]));
    expect(screen.getByTestId('session-reached').textContent).toBe('Newest');
    // An older read that fails after a newer one answered does not mark the list failed.
    const failing: Array<(e: Error) => void> = [];
    m.sessionReached.mockImplementationOnce(() => new Promise<AgentSessionReach[]>((_, fail) => failing.push(fail)));
    m.push(callRow({ id: 'k3' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    m.sessionReached.mockImplementationOnce(async () => []);
    m.push(callRow({ id: 'k4' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    await waitFor(() => expect(screen.getByText('no Connection yet')).toBeTruthy());
    await act(async () => failing[0]!(new Error('late')));
    expect(screen.queryByTestId('session-reached-failed')).toBeNull();
    expect(screen.getByText('no Connection yet')).toBeTruthy();
  });

  it('says the Reached Connections could not be read, not that there are none', async () => {
    installAtelierMock({ agentAccess: { sessionReached: async () => Promise.reject(new Error('boom')) } });
    render(<SessionPage page={{ kind: 'session', sessionId: 's1', tokenId: 't1' }} state={STATE} openConnection={() => {}} onOpenQuery={() => {}} onNavigate={() => {}} />);
    expect((await screen.findByTestId('session-reached-failed')).textContent).toBe('could not be read');
    expect(screen.queryByText('no Connection yet')).toBeNull();
  });

  it('lists the Activity newest first, appends a live call of this session only, and fills in its request', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const first = callRow({ id: 'k1', ts: ago(5) });
    const calls = [first];
    const m = mount({ calls });
    await waitFor(() => expect(screen.getAllByTestId('activity-row')).toHaveLength(1));
    const next = callRow({ id: 'k2', ts: ago(0), tool: 'count' });
    m.push({ ...next, sessionId: 'other' } as AgentCallSummary);
    m.push(next);
    expect(screen.getAllByTestId('activity-row').map((r) => r.dataset.callId)).toEqual(['k2', 'k1']);
    // Pushed without its request: the newest page is read again shortly after.
    calls.unshift(next);
    const before = m.listCalls.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(m.listCalls.mock.calls.length).toBeGreaterThan(before);
    fireEvent.click(screen.getAllByTestId('activity-row')[0]!);
    await waitFor(() => expect(screen.getByTestId('activity-request').textContent).toContain('"filter"'));
  });

  it('fills in the request of every call in a burst longer than one page', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const calls: AgentCallRow[] = [];
    const m = mount({ calls, paged: true });
    await waitFor(() => expect(m.listCalls).toHaveBeenCalled());
    // 60 calls pushed before the newest page is read again: more than its 50 rows.
    const burst = Array.from({ length: 60 }, (_, i) => callRow({ id: `b${String(i).padStart(2, '0')}`, ts: new Date(Date.now() - (60 - i) * 1000).toISOString() }));
    for (const c of burst) m.push(c);
    calls.push(...burst);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    // The grid holds 60 rows and renders a window of them.
    const grid = screen.getByRole('grid');
    expect(grid.getAttribute('aria-rowcount')).toBe('61');
    // The oldest pushed call lies past the first page; its request is read all the same.
    grid.focus();
    fireEvent.keyDown(grid, { key: 'End' });
    fireEvent.keyDown(grid, { key: 'Enter' });
    await waitFor(() => expect(screen.getByTestId('activity-request').textContent).toContain('"filter"'));
    expect(screen.getAllByTestId('activity-row').find((r) => r.dataset.callId === 'b00')?.getAttribute('aria-expanded')).toBe('true');
  });

  it('sizes the Activity list to its rows as measured on a page that scrolls, to the cap at most', async () => {
    // jsdom lays nothing out: report each row's height the way a browser's ResizeObserver does.
    const observed = new Set<Element>();
    let openHeight = 180;
    const heightOf = (el: Element) => (el.getAttribute('aria-expanded') === 'true' ? openHeight : 34);
    let report: ResizeObserverCallback = () => {};
    class Measuring {
      constructor(cb: ResizeObserverCallback) {
        report = cb;
      }
      observe(el: Element) {
        observed.add(el);
        report([{ target: el, borderBoxSize: [{ blockSize: heightOf(el), inlineSize: 800 }] } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver);
      }
      unobserve(el: Element) {
        observed.delete(el);
      }
      disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', Measuring);
    try {
      mount({ calls: [callRow({ id: 'k1', ts: ago(2) }), callRow({ id: 'k2', ts: ago(1) })] });
      await waitFor(() => expect(screen.getAllByTestId('activity-row')).toHaveLength(2));
      expect(screen.getByTestId('activity-scroll').style.height).toBe('68px');
      expect(screen.getByTestId('activity-scroll').style.flex).toBe('');
      fireEvent.click(screen.getAllByTestId('activity-row')[0]!);
      // The open row's height, as measured, and no more: not the cap.
      await act(async () => {
        for (const el of observed) report([{ target: el, borderBoxSize: [{ blockSize: heightOf(el), inlineSize: 800 }] } as unknown as ResizeObserverEntry], {} as ResizeObserver);
      });
      expect(screen.getByTestId('activity-scroll').style.height).toBe('214px');
      // A detail taller than the cap is held to it.
      openHeight = 900;
      await act(async () => {
        for (const el of observed) report([{ target: el, borderBoxSize: [{ blockSize: heightOf(el), inlineSize: 800 }] } as unknown as ResizeObserverEntry], {} as ResizeObserver);
      });
      expect(screen.getByTestId('activity-scroll').style.height).toBe('520px');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('has no Agent column and no View session, for every call is of this session', async () => {
    mount({ calls: [callRow({ id: 'k1' })] });
    await waitFor(() => expect(screen.getAllByTestId('activity-row')).toHaveLength(1));
    expect(within(screen.getByRole('grid')).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Time', 'Tool', 'Target', 'Result']);
    fireEvent.click(screen.getByTestId('activity-row'));
    expect(within(screen.getByTestId('activity-detail')).queryByRole('button', { name: 'View session' })).toBeNull();
  });

  it('shows the result in words, and tints a refused row and a failed row apart', async () => {
    mount({
      calls: [
        callRow({ id: 'ok', ts: ago(4) }),
        callRow({ id: 'no', ts: ago(3), outcome: 'NOT_OPEN' }),
        callRow({ id: 'late', ts: ago(2), outcome: 'TIMEOUT' }),
        callRow({ id: 'ask', ts: ago(1), outcome: 'INPUT_REQUIRED' }),
      ],
    });
    await waitFor(() => expect(screen.getAllByTestId('activity-row')).toHaveLength(4));
    const results = screen.getAllByTestId('activity-result').map((r) => r.textContent);
    expect(results).toEqual(['asked you to open Shop (prod)', 'failed · timed out', 'refused · not open', '50 documents · 38 ms']);
    const rows = screen.getAllByTestId('activity-row');
    expect(rows.map((r) => r.dataset.refused ?? null)).toEqual([null, null, 'true', null]);
    expect(rows.map((r) => r.dataset.failed ?? null)).toEqual([null, 'true', null, null]);
    const background = (r: HTMLElement) => r.style.background;
    expect(background(rows[2]!)).toContain('--atelier-warn-soft');
    expect(background(rows[1]!)).toContain('--atelier-red-soft');
    expect(background(rows[3]!)).toBe('');
  });

  it('offers the outcome filter All, OK, Refused and Failed, each read through the Read Log', async () => {
    const m = mount({
      calls: [callRow({ id: 'ok', ts: ago(3) }), callRow({ id: 'no', ts: ago(2), outcome: 'NOT_OPEN' }), callRow({ id: 'late', ts: ago(1), outcome: 'TIMEOUT' })],
    });
    await waitFor(() => expect(screen.getAllByTestId('activity-row')).toHaveLength(3));
    const filter = screen.getByTestId('activity-outcome');
    expect(within(filter).getAllByRole('radio').map((r) => (r as HTMLInputElement).value)).toEqual(['all', 'ok', 'refused', 'failed']);
    expect(screen.queryByRole('button', { name: 'Refused only' })).toBeNull();
    fireEvent.click(within(filter).getByLabelText('Failed'));
    await waitFor(() => expect(screen.getAllByTestId('activity-row').map((r) => r.dataset.callId)).toEqual(['late']));
    expect(m.queries.at(-1)).toMatchObject({ sessionId: 's1', outcome: 'failed' });
    fireEvent.click(within(filter).getByLabelText('Refused'));
    await waitFor(() => expect(screen.getAllByTestId('activity-row').map((r) => r.dataset.callId)).toEqual(['no']));
    expect(m.queries.at(-1)).toMatchObject({ sessionId: 's1', outcome: 'refused' });
    expect(screen.queryByText('No failed call in this session.')).toBeNull();
  });

  it('says which filter found nothing', async () => {
    mount({ calls: [callRow({ id: 'ok' })] });
    await waitFor(() => expect(screen.getAllByTestId('activity-row')).toHaveLength(1));
    const filter = screen.getByTestId('activity-outcome');
    fireEvent.click(within(filter).getByLabelText('Failed'));
    expect(await screen.findByText('No failed call in this session.')).toBeTruthy();
    fireEvent.click(within(filter).getByLabelText('Refused'));
    expect(await screen.findByText('No refused call in this session.')).toBeTruthy();
  });

  it('reads older rows by itself when the end of the list is in view, until a page comes back empty', async () => {
    const m = mount({ calls: [callRow({ id: 'k1' })] });
    await waitFor(() => expect(screen.getAllByTestId('activity-row')).toHaveLength(1));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Load older' })).toBeNull());
    expect(m.queries.at(-1)).toMatchObject({ sessionId: 's1', before: { ts: callRow().ts, id: 'k1' } });
  });

  it('keeps Load older for a list whose end is not in view, and it reads the next page by hand', async () => {
    const calls = Array.from({ length: 120 }, (_, i) => callRow({ id: `c${String(i).padStart(3, '0')}`, ts: new Date(Date.now() - (i + 1) * 1000).toISOString() }));
    const m = mount({ calls, paged: true });
    await waitFor(() => expect(screen.getByRole('grid').getAttribute('aria-rowcount')).toBe('51'));
    expect(m.queries).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Load older' }));
    await waitFor(() => expect(screen.getByRole('grid').getAttribute('aria-rowcount')).toBe('101'));
    // The page after the 50th row, newest first: c049 is the 50th.
    expect(m.queries[1]).toMatchObject({ before: { id: 'c049' } });
  });

  it('opens an ok, uncut find as a query, and offers Copy only on a refused or cut one', async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const m = mount({
      calls: [
        callRow({ id: 'ok', ts: ago(3) }),
        callRow({ id: 'no', ts: ago(2), outcome: 'JS_NOT_ALLOWED', request: '{"filter":{"$where":"sleep(1)"}}' }),
        callRow({ id: 'cut', ts: ago(1), requestTruncated: true, request: '{"truncated":true,"bytes":20000,"head":"{"}' }),
        callRow({ id: 'schema', ts: ago(0), tool: 'collection_schema' }),
      ],
    });
    await waitFor(() => expect(screen.getAllByTestId('activity-row')).toHaveLength(4));
    const open = (id: string) => {
      const row = screen.getAllByTestId('activity-row').find((r) => r.dataset.callId === id)!;
      fireEvent.click(row);
      return within(row).getByTestId('activity-detail');
    };
    for (const id of ['no', 'cut', 'schema']) {
      const detail = open(id);
      expect(within(detail).queryByRole('button', { name: 'Open as query' })).toBeNull();
      expect(within(detail).getByRole('button', { name: 'Copy' })).toBeTruthy();
    }
    const detail = open('ok');
    fireEvent.click(within(detail).getByRole('button', { name: 'Open as query' }));
    expect(m.onOpenQuery).toHaveBeenCalledWith(expect.objectContaining({ kind: 'find', queryRaw: '{"status":"shipped"}', collection: 'orders' }));
    fireEvent.click(within(detail).getByRole('button', { name: 'Copy' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(writeText.mock.calls[0]![0]).toContain('"status": "shipped"');
  });

  it('renders a hostile request as text', async () => {
    mount({ calls: [callRow({ request: '{"filter":{"x":"<img src=x onerror=alert(1)><a href=\\"https://evil\\">go</a>"}}' })] });
    await waitFor(() => expect(screen.getAllByTestId('activity-row')).toHaveLength(1));
    fireEvent.click(screen.getByTestId('activity-row'));
    const request = screen.getByTestId('activity-request');
    expect(request.textContent).toContain('<img src=x');
    expect(request.querySelector('img, a')).toBeNull();
  });

  describe('the detail of an error row', () => {
    const open = (id: string) => {
      const row = screen.getAllByTestId('activity-row').find((r) => r.dataset.callId === id)!;
      fireEvent.click(row);
      return within(row).getByTestId('activity-detail');
    };

    it('shows what the Agent was told, with the server code and its name, and the outcome as refused or failed', async () => {
      const told = 'DB_ERROR: The database rejected the operation. (server code 2 BadValue) Hint: check operator names.';
      mount({
        calls: [
          callRow({ id: 'db', ts: ago(3), outcome: 'DB_ERROR', serverCode: 2, codeName: 'BadValue', errorMessage: told }),
          callRow({ id: 'no', ts: ago(2), outcome: 'NOT_OPEN', errorMessage: 'NOT_OPEN: not open.' }),
        ],
      });
      await waitFor(() => expect(screen.getAllByTestId('activity-row')).toHaveLength(2));
      const failed = open('db');
      expect(within(failed).getByTestId('activity-detail-outcome').textContent).toBe('failed · database error (DB_ERROR)');
      expect(within(failed).getByText('What the Agent was told')).toBeTruthy();
      expect(within(failed).getByTestId('activity-told').textContent).toBe(told);
      expect(within(failed).getByTestId('activity-server-code').textContent).toBe('server code 2 BadValue');
      const refused = open('no');
      expect(within(refused).getByTestId('activity-detail-outcome').textContent).toBe('refused · not open (NOT_OPEN)');
      expect(within(refused).getByTestId('activity-told').textContent).toBe('NOT_OPEN: not open.');
      expect(within(refused).queryByTestId('activity-server-code')).toBeNull();
    });

    it('says no detail was recorded for an error row written before the log kept it', async () => {
      mount({ calls: [callRow({ id: 'old', outcome: 'TIMEOUT', errorMessage: null })] });
      await waitFor(() => expect(screen.getAllByTestId('activity-row')).toHaveLength(1));
      const detail = open('old');
      expect(within(detail).getByTestId('activity-told').textContent).toBe('No detail recorded');
      expect(within(detail).queryByTestId('activity-server-code')).toBeNull();
    });

    it('has no such block on an ok row or a paused call', async () => {
      mount({ calls: [callRow({ id: 'ok', ts: ago(2) }), callRow({ id: 'ask', ts: ago(1), outcome: 'INPUT_REQUIRED' })] });
      await waitFor(() => expect(screen.getAllByTestId('activity-row')).toHaveLength(2));
      for (const id of ['ok', 'ask']) {
        const detail = open(id);
        expect(within(detail).queryByTestId('activity-told')).toBeNull();
        expect(within(detail).queryByText('What the Agent was told')).toBeNull();
      }
    });

    it('renders hostile text from the Agent and the server as text, never as markup', async () => {
      mount({
        calls: [
          callRow({
            id: 'bad',
            outcome: 'DB_ERROR',
            serverCode: 2,
            codeName: '<b>Bold</b>',
            errorMessage: 'INVALID_INPUT: unknown field <img src=x onerror=alert(1)><a href="https://evil">go</a>',
          }),
        ],
      });
      await waitFor(() => expect(screen.getAllByTestId('activity-row')).toHaveLength(1));
      const detail = open('bad');
      const told = within(detail).getByTestId('activity-told');
      expect(told.textContent).toContain('<img src=x');
      expect(told.querySelector('img, a')).toBeNull();
      const code = within(detail).getByTestId('activity-server-code');
      expect(code.textContent).toBe('server code 2 <b>Bold</b>');
      expect(code.querySelector('b')).toBeNull();
    });
  });

  it('ends this session, and revokes the Agent only after the app confirm', async () => {
    const m = mount();
    fireEvent.click(await screen.findByRole('button', { name: 'End this session' }));
    await waitFor(() => expect(m.endSession).toHaveBeenCalledWith({ sessionId: 's1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Revoke laptop-claude…' }));
    const confirm = await screen.findByRole('dialog', { name: 'Revoke “laptop-claude”?' });
    fireEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(m.revokeToken).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Revoke laptop-claude…' }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Revoke “laptop-claude”?' })).getByRole('button', { name: 'Revoke' }));
    await waitFor(() => expect(m.revokeToken).toHaveBeenCalledWith({ id: 't1' }));
  });

  it('shows an ended session read-only, found among the stored sessions', async () => {
    const m = mount({ state: agentState({ tokens: [token('t1', 'laptop-claude')] }), stored: [storedRow({ id: 'other' }), storedRow()] });
    const page = await screen.findByTestId('session-identity');
    expect(screen.getByTestId('agents-page-session').dataset.ended).toBe('true');
    expect(screen.getByTestId('session-when').textContent).toContain('ended');
    expect(screen.getByTestId('session-when').textContent).toContain('the client closed it');
    expect(within(page).queryByRole('button', { name: 'End this session' })).toBeNull();
    expect(within(page).queryByRole('button', { name: /Revoke/ })).toBeNull();
    // One read by id, never a scan of the sessions.
    expect(m.getSession).toHaveBeenCalledTimes(1);
    expect(m.getSession).toHaveBeenCalledWith({ id: 's1' });
  });

  it('says so when the session is not in the Read Log any more', async () => {
    mount({ state: agentState(), stored: [] });
    expect(await screen.findByText('This session is not in the Agent Read Log any more.')).toBeTruthy();
  });

  it('loads with one getSession call and one sessionReached call, live or ended', async () => {
    const live = mount({ stored: [storedRow({ endedAt: null, endReason: null })] });
    await screen.findByTestId('session-identity');
    await waitFor(() => expect(live.sessionReached).toHaveBeenCalledTimes(1));
    expect(live.getSession).toHaveBeenCalledTimes(1);
    expect(live.getSession).toHaveBeenCalledWith({ id: 's1' });
  });

  it('steps to the previous and the next session of the same Agent, disabled at either end', async () => {
    const m = mount({ state: agentState({ tokens: [token('t1', 'laptop-claude')] }), stored: [storedRow()], olderId: 'older-1', newerId: null });
    await screen.findByTestId('session-identity');
    const previous = screen.getByRole('button', { name: 'Previous session' }) as HTMLButtonElement;
    const next = screen.getByRole('button', { name: 'Next session' }) as HTMLButtonElement;
    expect(previous.disabled).toBe(false);
    expect(next.disabled).toBe(true);
    fireEvent.click(previous);
    expect(m.onNavigate).toHaveBeenCalledWith(expect.objectContaining({ kind: 'session', sessionId: 'older-1', tokenId: 't1', agentName: 'laptop-claude' }));
    fireEvent.click(next);
    expect(m.onNavigate.mock.calls.filter(([p]) => p.kind === 'session' && p.sessionId === 'older-1')).toHaveLength(1);
  });

  it('offers Next when a newer session exists and Previous is disabled at the oldest', async () => {
    const m = mount({ state: agentState({ tokens: [token('t1', 'laptop-claude')] }), stored: [storedRow()], olderId: null, newerId: 'newer-1' });
    await screen.findByTestId('session-identity');
    expect((screen.getByRole('button', { name: 'Previous session' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Next session' }));
    expect(m.onNavigate).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'newer-1' }));
  });

  it("hands the tab the session's folder and start once read, so its label tells it from the others, and only once", async () => {
    const stored = storedRow();
    const m = mount({ state: agentState({ tokens: [token('t1', 'laptop-claude')] }), stored: [stored] });
    await waitFor(() =>
      expect(m.onNavigate).toHaveBeenCalledWith({
        kind: 'session',
        sessionId: 's1',
        tokenId: 't1',
        agentName: 'laptop-claude',
        where: 'shop-api',
        startedAt: stored.startedAt,
      }),
    );
    expect(m.onNavigate).toHaveBeenCalledTimes(1);
  });

  it('hands the tab the start alone when the link carried the Agent and the folder but not the start', async () => {
    const stored = storedRow();
    const m = mount({
      state: agentState({ tokens: [token('t1', 'laptop-claude')] }),
      stored: [stored],
      pageOver: { agentName: 'laptop-claude', where: 'shop-api' },
    });
    await waitFor(() => expect(m.onNavigate).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 's1', startedAt: stored.startedAt })));
  });

  it('sends nothing when the link already carried the folder and the start', async () => {
    const stored = storedRow();
    const m = mount({
      state: agentState({ tokens: [token('t1', 'laptop-claude')] }),
      stored: [stored],
      pageOver: { agentName: 'laptop-claude', where: 'shop-api', startedAt: stored.startedAt },
    });
    await screen.findByTestId('session-identity');
    expect(m.onNavigate).not.toHaveBeenCalled();
  });

  it('enables Next session when a newer session of the Agent starts while the page is open', async () => {
    let newerId: string | null = null;
    const getSession = vi.fn(async () => ({ session: storedRow(), olderId: null, newerId }));
    installAtelierMock({ agentAccess: { getSession } });
    const view = (state: AgentAccessState) => (
      <SessionPage page={{ kind: 'session', sessionId: 's1', tokenId: 't1' }} state={state} openConnection={() => {}} onOpenQuery={() => {}} onNavigate={() => {}} />
    );
    const before = agentState({ tokens: [token('t1', 'laptop-claude')] });
    const { rerender } = render(view(before));
    await screen.findByTestId('session-identity');
    expect((screen.getByRole('button', { name: 'Next session' }) as HTMLButtonElement).disabled).toBe(true);
    // The newer session starts: the state gains it and the read now knows its id.
    newerId = 's2';
    rerender(view(agentState({ tokens: [token('t1', 'laptop-claude')], sessions: [{ ...LIVE, id: 's2' }] })));
    await waitFor(() => expect((screen.getByRole('button', { name: 'Next session' }) as HTMLButtonElement).disabled).toBe(false));
    expect(getSession).toHaveBeenCalledTimes(2);
  });

  it('says it could not load the session on a failed read, and Retry reads it again', async () => {
    let fail = true;
    const getSession = vi.fn(async () => {
      if (fail) throw new Error('boom');
      return { session: storedRow(), olderId: null, newerId: null };
    });
    installAtelierMock({ agentAccess: { getSession } });
    render(<SessionPage page={{ kind: 'session', sessionId: 's1', tokenId: 't1' }} state={agentState({ tokens: [token('t1', 'laptop-claude')] })} openConnection={() => {}} onOpenQuery={() => {}} onNavigate={() => {}} />);
    expect(await screen.findByText('Could not load this session.')).toBeTruthy();
    expect(screen.queryByText('This session is not in the Agent Read Log any more.')).toBeNull();
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByTestId('session-identity');
    expect(screen.queryByText('Could not load this session.')).toBeNull();
    expect(getSession).toHaveBeenCalledTimes(2);
  });

  it("lists this session's Needs you, and opens a Proposal reviewed from Home with its check", async () => {
    setOpenProposals([proposal({ id: 'p1', backers: [{ ...proposal().backers[0]!, sessionId: 's1' }] }), proposal({ id: 'p2', backers: [{ ...proposal().backers[0]!, sessionId: 's9' }] })]);
    mount({
      proposalId: 'p1',
      state: agentState({
        sessions: [LIVE],
        tokens: [token('t1', 'laptop-claude')],
        connectionRequests: [
          {
            sessionId: 's1',
            tokenName: 'laptop-claude',
            clientName: 'claude-code',
            folder: null,
            connectionId: 'c-shop',
            connectionName: 'Shop (prod)',
            firstAt: ago(2),
            lastAt: ago(1),
            count: 1,
            lastTool: 'find',
            database: 'shop',
            collection: 'orders',
            lastOutcome: 'refused',
          },
        ],
      }),
    });
    const needs = await screen.findByTestId('needs-you');
    expect(within(needs).getAllByTestId('needs-you-request')).toHaveLength(1);
    expect(within(needs).getAllByTestId('needs-you-proposal').map((p) => p.dataset.proposalId)).toEqual(['p1']);
    const card = await within(needs).findByTestId('proposal-card');
    expect(card.dataset.proposalId).toBe('p1');
    await waitFor(() => expect(within(card).getByTestId('proposal-check').textContent).toBe('3 of 3 sampled documents in orders resolve'));
  });
});
