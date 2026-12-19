// X30 §19.6, §19.8: All activity names the Agent and Connection of every row,
// filters by Agent, Connection, tool, outcome, session and time, opens a row's
// session, and is a virtualized grid a keyboard can use.
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '../helpers/render';
import { connectionFixture, installAtelierMock, uninstallAtelierMock } from '../helpers/atelierMock';
import { installScrollClamp, setScrollLimit } from '../helpers/scrollClamp';
import { agentState, token } from '../helpers/agentsWorkspace';
import { callRow } from '../helpers/agentProposalFixture';
import type { ComponentProps } from 'react';
import { AgentsTab } from '../../src/features/agents/AgentsTab';
import { AllActivityPage } from '../../src/features/agents/AllActivityPage';
import type { AgentsPage, AgentsPageView } from '../../src/features/agents/agentsPage';
import type { AgentCallFacets, AgentCallRow, AgentCallsQuery, AgentCallSummary, ConnectionSummary } from '@shared/types';

afterEach(() => {
  uninstallAtelierMock();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

type ActivityPage = Extract<AgentsPage, { kind: 'activity' }>;

const SHOP = connectionFixture({ id: 'c-shop', name: 'Shop' });
const CRM = connectionFixture({ id: 'c-crm', name: 'Crm' });

const ago = (s: number) => new Date(Date.now() - s * 1000).toISOString();

/** `n` calls, newest first, one second apart. */
function calls(n: number, over: (i: number) => Partial<AgentCallRow> = () => ({})): AgentCallRow[] {
  return Array.from({ length: n }, (_, i) => callRow({ id: `k${String(i).padStart(4, '0')}`, ts: ago(i + 1), ...over(i) }));
}

function mount(
  opts: {
    page?: ActivityPage;
    rows?: AgentCallRow[];
    facets?: AgentCallFacets;
    connections?: ConnectionSummary[];
    facetsFail?: boolean;
    /** Holds a read until the promise it returns settles: for a read that is still out when the filter changes. */
    gate?: (q: AgentCallsQuery) => Promise<void> | undefined;
    /** The rows a read answers from, when they depend on the filter. */
    rowsFor?: (q: AgentCallsQuery) => AgentCallRow[];
    view?: AgentsPageView;
    onViewChange?: (patch: Partial<AgentsPageView>) => void;
  } = {},
) {
  const rows = opts.rows ?? [];
  let facets = opts.facets ?? { connections: [], tools: [], agents: [] };
  const queries: AgentCallsQuery[] = [];
  const listeners = new Set<(c: AgentCallSummary) => void>();
  const listCalls = vi.fn(async (q: AgentCallsQuery) => {
    queries.push(q);
    await opts.gate?.(q);
    const b = q.before;
    const source = opts.rowsFor?.(q) ?? rows;
    const older = b ? source.filter((c) => c.ts < b.ts || (c.ts === b.ts && c.id < b.id)) : source;
    return older.slice(0, q.limit);
  });
  const listCallFacets = vi.fn(async () => {
    if (opts.facetsFail) throw new Error('facets');
    return facets;
  });
  installAtelierMock({
    agentAccess: {
      listCalls,
      listCallFacets,
      onCall: (cb) => {
        listeners.add(cb);
        return () => listeners.delete(cb);
      },
    },
  });
  const onNavigate = vi.fn<(p: AgentsPage) => void>();
  const onOpenQuery = vi.fn();
  const element = (page: ActivityPage) => (
    <AllActivityPage
      page={page}
      state={agentState({ tokens: [token('t2', 'zed'), token('t1', 'alpha')] })}
      connections={opts.connections ?? [SHOP, CRM]}
      onNavigate={onNavigate}
      onOpenQuery={onOpenQuery}
      view={opts.view}
      onViewChange={opts.onViewChange}
    />
  );
  const view = render(element(opts.page ?? { kind: 'activity' }));
  return {
    queries,
    listCalls,
    listCallFacets,
    onNavigate,
    rerender: (page: ActivityPage) => view.rerender(element(page)),
    push: (c: AgentCallSummary) => act(() => listeners.forEach((l) => l(c))),
    /** What the next `list-call-facets` read answers. */
    setFacets: (next: AgentCallFacets) => {
      facets = next;
    },
  };
}

const gridRows = () => screen.queryAllByTestId('activity-row');
const rowOf = (id: string) => gridRows().find((r) => r.dataset.callId === id)!;

describe('All activity: the table', () => {
  it('says who asked and where: the Agent and client, then the Connection before database.collection', async () => {
    mount({ rows: [callRow({ id: 'a', tokenName: 'laptop-claude', clientName: 'claude-code' })] });
    await waitFor(() => expect(gridRows()).toHaveLength(1));
    const grid = screen.getByRole('grid');
    expect(within(grid).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Time', 'Agent', 'Tool', 'Target', 'Result']);
    const cells = within(rowOf('a')).getAllByRole('gridcell').map((c) => c.textContent);
    expect(cells.slice(1)).toEqual(['laptop-claude · claude-code', 'find', 'Shop (prod) › shop.orders', '50 documents · 38 ms']);
  });

  it('reads a row whose Connection is gone as "(deleted Connection <short id>)", and one with no token as an unknown Agent', async () => {
    mount({ rows: [callRow({ id: 'a', connectionId: 'c-gone-12345', connectionName: null, tokenName: null, clientName: null })] });
    await waitFor(() => expect(gridRows()).toHaveLength(1));
    const cells = within(rowOf('a')).getAllByRole('gridcell').map((c) => c.textContent);
    expect(cells[1]).toBe('Unknown Agent');
    expect(cells[3]).toBe('(deleted Connection c-gone-1) › shop.orders');
  });

  it('shows an Agent or Connection name as text, never as markup', async () => {
    mount({ rows: [callRow({ id: 'a', tokenName: '<img src=x onerror=alert(1)>', connectionName: '<b>Shop</b>' })] });
    await waitFor(() => expect(gridRows()).toHaveLength(1));
    expect(rowOf('a').querySelector('img, b')).toBeNull();
    expect(rowOf('a').textContent).toContain('<img src=x onerror=alert(1)>');
    expect(rowOf('a').textContent).toContain('<b>Shop</b>');
  });

  it('gives the time cell the local date and time as its tooltip, never the stored UTC text', async () => {
    const ts = new Date(2026, 10, 27, 9, 12, 5).toISOString();
    mount({ rows: [callRow({ id: 'a', ts })] });
    await waitFor(() => expect(gridRows()).toHaveLength(1));
    const title = within(rowOf('a')).getAllByRole('gridcell')[0]!.getAttribute('title')!;
    expect(title).toBe(new Date(ts).toLocaleString());
    expect(title).not.toBe(ts);
    expect(title).not.toMatch(/[TZ]/);
  });

  it('opens the session from the Agent cell, and not the row, for a row that has one', async () => {
    const m = mount({ rows: [callRow({ id: 'a', sessionId: 's9', tokenId: 't1', tokenName: 'alpha', clientName: 'cursor' })] });
    await waitFor(() => expect(gridRows()).toHaveLength(1));
    fireEvent.click(within(rowOf('a')).getByRole('button', { name: 'alpha · cursor' }));
    expect(m.onNavigate).toHaveBeenCalledTimes(1);
    expect(m.onNavigate).toHaveBeenCalledWith({ kind: 'session', sessionId: 's9', agentName: 'alpha', where: 'cursor', tokenId: 't1' });
    expect(rowOf('a').getAttribute('aria-expanded')).toBe('false');
  });

  it('offers no session button for a row written outside a session', async () => {
    mount({ rows: [callRow({ id: 'a', sessionId: null })] });
    await waitFor(() => expect(gridRows()).toHaveLength(1));
    expect(within(rowOf('a')).queryByRole('button')).toBeNull();
    fireEvent.click(rowOf('a'));
    expect(within(rowOf('a')).queryByRole('button', { name: 'View session' })).toBeNull();
  });

  it('opens a row\'s detail with View session, which opens the session', async () => {
    const m = mount({ rows: [callRow({ id: 'a', sessionId: 's9', tokenId: 't2', tokenName: 'zed', clientName: null })] });
    await waitFor(() => expect(gridRows()).toHaveLength(1));
    fireEvent.click(rowOf('a'));
    expect(rowOf('a').getAttribute('aria-expanded')).toBe('true');
    const detail = within(rowOf('a')).getByTestId('activity-detail');
    fireEvent.click(within(detail).getByRole('button', { name: 'View session' }));
    expect(m.onNavigate).toHaveBeenCalledWith({ kind: 'session', sessionId: 's9', agentName: 'zed', where: null, tokenId: 't2' });
    // A click inside the detail is the detail's: the row stays open.
    expect(rowOf('a').getAttribute('aria-expanded')).toBe('true');
  });
});

describe('All activity: the filters', () => {
  it('offers the Connections and tools of the log, a Connection deleted since by its last name', async () => {
    mount({
      connections: [SHOP],
      facets: { connections: [{ id: 'c-shop', name: 'Shop (old name)' }, { id: 'c-gone', name: 'Legacy' }, { id: 'c-nameless', name: null }], tools: ['find', 'aggregate'], agents: [] },
    });
    await waitFor(() => expect((screen.getByLabelText('Tool') as HTMLSelectElement).options.length).toBe(3));
    const labels = (name: string) => [...(screen.getByLabelText(name) as HTMLSelectElement).options].map((o) => o.textContent);
    expect(labels('Tool')).toEqual(['Every tool', 'aggregate', 'find']);
    expect(labels('Connection')).toEqual(['Every Connection', '(deleted Connection c-namele)', 'Legacy (deleted)', 'Shop']);
  });

  it('keeps the Connections the app holds when the facets read fails', async () => {
    const m = mount({ facetsFail: true });
    await waitFor(() => expect(m.listCallFacets).toHaveBeenCalled());
    expect([...(screen.getByLabelText('Connection') as HTMLSelectElement).options].map((o) => o.textContent)).toEqual(['Every Connection', 'Crm', 'Shop']);
    expect([...(screen.getByLabelText('Tool') as HTMLSelectElement).options].map((o) => o.textContent)).toEqual(['Every tool']);
  });

  it('shows a Connection the page was opened on even when nothing else lists it', async () => {
    mount({ page: { kind: 'activity', connectionId: 'c-elsewhere' }, connections: [] });
    const select = screen.getByLabelText('Connection') as HTMLSelectElement;
    expect(select.value).toBe('c-elsewhere');
    expect(select.selectedOptions[0]!.textContent).toBe('(deleted Connection c-elsewh)');
  });

  it('offers an Agent the log holds and the app no longer does, marked revoked, and filters on it', async () => {
    const m = mount({ facets: { connections: [], tools: [], agents: [{ id: 't-gone', name: 'ci-bot', revoked: true }] } });
    await waitFor(() => expect((screen.getByLabelText('Agent') as HTMLSelectElement).options.length).toBeGreaterThan(1));
    const agentSelect = screen.getByLabelText('Agent') as HTMLSelectElement;
    expect([...agentSelect.options].map((o) => o.textContent)).toContain('ci-bot (revoked)');
    fireEvent.change(agentSelect, { target: { value: 't-gone' } });
    expect(m.onNavigate).toHaveBeenLastCalledWith({ kind: 'activity', tokenId: 't-gone' });
  });

  it('puts the tool, the session and the time into the page, and each is read through the log', async () => {
    const m = mount({ facets: { connections: [], tools: ['count', 'find'], agents: [] } });
    await waitFor(() => expect((screen.getByLabelText('Tool') as HTMLSelectElement).options.length).toBe(3));
    fireEvent.change(screen.getByLabelText('Tool'), { target: { value: 'count' } });
    expect(m.onNavigate).toHaveBeenLastCalledWith({ kind: 'activity', tool: 'count' });
    fireEvent.change(screen.getByLabelText('Time'), { target: { value: 'week' } });
    expect(m.onNavigate).toHaveBeenLastCalledWith({ kind: 'activity', since: 'week' });
    fireEvent.change(screen.getByLabelText('Time'), { target: { value: '' } });
    expect(m.onNavigate).toHaveBeenLastCalledWith({ kind: 'activity', since: undefined });
    fireEvent.change(screen.getByLabelText('Tool'), { target: { value: '' } });
    expect(m.onNavigate).toHaveBeenLastCalledWith({ kind: 'activity', tool: undefined });
  });

  it('offers the Time windows of X30 §19.6', () => {
    mount();
    expect([...(screen.getByLabelText('Time') as HTMLSelectElement).options].map((o) => o.textContent)).toEqual([
      'Any time',
      'Last hour',
      'Last 24 hours',
      'Last 7 days',
      'Last 30 days',
    ]);
  });

  it('reads the Log with the session, the tool and a time resolved when the read is made', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date(Date.UTC(2026, 10, 27, 12, 0, 0)));
    const m = mount({ page: { kind: 'activity', sessionId: 's1', tool: 'find', since: 'day', tokenId: 't1', outcome: 'failed' } });
    await waitFor(() => expect(m.queries.length).toBeGreaterThan(0));
    expect(m.queries[0]).toEqual({ outcome: 'failed', tokenId: 't1', sessionId: 's1', tool: 'find', since: '2026-11-26T12:00:00.000Z', limit: 50 });
  });

  it('does not read again when the page re-renders with the same filter, but reads again for a new window', async () => {
    const m = mount({ page: { kind: 'activity', since: 'hour' } });
    await waitFor(() => expect(m.queries).toHaveLength(1));
    m.rerender({ kind: 'activity', since: 'hour' });
    await act(async () => {});
    expect(m.queries).toHaveLength(1);
    m.rerender({ kind: 'activity', since: 'week' });
    await waitFor(() => expect(m.queries).toHaveLength(2));
    expect(Date.parse(m.queries[1]!.since!)).toBeLessThan(Date.parse(m.queries[0]!.since!));
  });

  it('shows the session as a chip, and removing it lets the other sessions in', async () => {
    const m = mount({ page: { kind: 'activity', sessionId: '0123456789abcdef', tool: 'find' } });
    const chip = screen.getByTestId('activity-session');
    expect(chip.textContent).toContain('Session 01234567');
    fireEvent.click(within(chip).getByRole('button', { name: 'Show every session, not only 01234567' }));
    expect(m.onNavigate).toHaveBeenCalledWith({ kind: 'activity', sessionId: undefined, tool: 'find' });
  });

  it('has no session chip when the page names no session', () => {
    mount();
    expect(screen.queryByTestId('activity-session')).toBeNull();
  });

  it('adds a live call only when it matches the window, the tool and the session', async () => {
    const m = mount({ page: { kind: 'activity', tool: 'count', sessionId: 's1', since: 'hour' } });
    await waitFor(() => expect(m.queries).toHaveLength(1));
    const call = callRow({ id: 'live', ts: new Date().toISOString(), tool: 'count', sessionId: 's1' });
    m.push({ ...call, tool: 'find' });
    m.push({ ...call, id: 'other-session', sessionId: 's2' });
    m.push({ ...call, id: 'too-old', ts: ago(2 * 3600) });
    expect(gridRows()).toHaveLength(0);
    m.push(call);
    expect(gridRows().map((r) => r.dataset.callId)).toEqual(['live']);
  });
});

describe('All activity: the Time window moves with the clock', () => {
  const advance = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
  const ids = () => gridRows().map((r) => r.dataset.callId);

  it('drops a row once it is older than the window, on the clock tick, without another read', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const m = mount({
      page: { kind: 'activity', since: 'hour' },
      rows: [callRow({ id: 'fresh', ts: ago(5 * 60) }), callRow({ id: 'old', ts: ago(55 * 60) })],
    });
    await waitFor(() => expect(ids()).toEqual(['fresh', 'old']));
    await advance(2 * 60_000);
    expect(ids()).toEqual(['fresh', 'old']);
    await advance(5 * 60_000);
    expect(ids()).toEqual(['fresh']);
    expect(screen.getByRole('grid').getAttribute('aria-rowcount')).toBe('2');
    // No newest-page read again: only the ask for older rows past the end.
    expect(m.queries.filter((q) => !q.before)).toHaveLength(1);
  });

  it('keeps every row of a list with no window, however old', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mount({ rows: [callRow({ id: 'a', ts: ago(5 * 60) }), callRow({ id: 'ancient', ts: '2020-01-01T00:00:00.000Z' })] });
    await waitFor(() => expect(ids()).toEqual(['a', 'ancient']));
    await advance(2 * 3_600_000);
    expect(ids()).toEqual(['a', 'ancient']);
  });

  it('reads older rows from the oldest one still inside the window', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    // One a minute: row i is i + 1 minutes old, so a page of 50 ends 50 minutes back.
    const m = mount({ page: { kind: 'activity', since: 'hour' }, rows: calls(90, (i) => ({ ts: ago((i + 1) * 60) })) });
    await waitFor(() => expect(screen.getByRole('grid').getAttribute('aria-rowcount')).toBe('51'));
    // 12 minutes on, the rows 49 and 50 minutes old are over the hour.
    await advance(12 * 60_000);
    expect(screen.getByRole('grid').getAttribute('aria-rowcount')).toBe('49');
    fireEvent.click(screen.getByRole('button', { name: 'Load older' }));
    await waitFor(() => expect(m.queries.some((q) => q.before)).toBe(true));
    expect(m.queries.find((q) => q.before)!.before!.id).toBe('k0047');
  });
});

describe('All activity: facets that move', () => {
  const FACETS = { connections: [{ id: 'c-shop', name: 'Shop' }], tools: ['find'], agents: [{ id: 't1', name: 'laptop-claude', revoked: false }] };
  const toolLabels = () => [...(screen.getByLabelText('Tool') as HTMLSelectElement).options].map((o) => o.textContent);

  async function mountWithClock() {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const m = mount({ facets: FACETS });
    await waitFor(() => expect(toolLabels()).toEqual(['Every tool', 'find']));
    expect(m.listCallFacets).toHaveBeenCalledTimes(1);
    return m;
  }
  const advance = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

  it('reads the facets again, once, when calls come in naming a tool the options lack', async () => {
    const m = await mountWithClock();
    m.setFacets({ ...FACETS, tools: ['count', 'find'] });
    m.push(callRow({ id: 'n1', tool: 'count' }));
    m.push(callRow({ id: 'n2', tool: 'count' }));
    m.push(callRow({ id: 'n3', tool: 'distinct' }));
    expect(m.listCallFacets).toHaveBeenCalledTimes(1);
    await advance(600);
    expect(m.listCallFacets).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(toolLabels()).toEqual(['Every tool', 'count', 'find']));
  });

  it('reads them again for a Connection the options lack, and offers it', async () => {
    const m = await mountWithClock();
    m.setFacets({ connections: [...FACETS.connections, { id: 'c-new', name: 'Brand new' }], tools: ['find'], agents: FACETS.agents });
    m.push(callRow({ id: 'n1', connectionId: 'c-new', connectionName: 'Brand new' }));
    await advance(600);
    expect(m.listCallFacets).toHaveBeenCalledTimes(2);
    await waitFor(() => expect([...(screen.getByLabelText('Connection') as HTMLSelectElement).options].map((o) => o.textContent)).toContain('Brand new (deleted)'));
  });

  it('reads them again for an Agent the options lack, and offers it', async () => {
    const m = await mountWithClock();
    m.setFacets({ ...FACETS, agents: [...FACETS.agents, { id: 't-new', name: 'fresh-agent', revoked: false }] });
    m.push(callRow({ id: 'n1', tokenId: 't-new', tokenName: 'fresh-agent' }));
    await advance(600);
    expect(m.listCallFacets).toHaveBeenCalledTimes(2);
    await waitFor(() => expect([...(screen.getByLabelText('Agent') as HTMLSelectElement).options].map((o) => o.textContent)).toContain('fresh-agent'));
  });

  it('does not read again for a call that names a tool and a Connection it already lists, or no Connection', async () => {
    const m = await mountWithClock();
    m.push(callRow({ id: 'n1', tool: 'find', connectionId: 'c-shop' }));
    m.push(callRow({ id: 'n2', tool: 'find', connectionId: null, connectionName: null }));
    await advance(2000);
    expect(m.listCallFacets).toHaveBeenCalledTimes(1);
  });

  it('does not read again for a known call that lands in the same step as the first read', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const m = mount({ facets: FACETS });
    // The first read resolves and a call naming only known things arrives before
    // React has run any effect: the check must see the options just read.
    await act(async () => {
      await m.listCallFacets.mock.results[0]?.value;
      m.push(callRow({ id: 'n1', tool: 'find', connectionId: 'c-shop' }));
    });
    await advance(2000);
    expect(m.listCallFacets).toHaveBeenCalledTimes(1);
  });

  it('keeps the options it had when a later read fails', async () => {
    const m = await mountWithClock();
    m.listCallFacets.mockRejectedValueOnce(new Error('gone'));
    m.push(callRow({ id: 'n1', tool: 'count' }));
    await advance(600);
    expect(m.listCallFacets).toHaveBeenCalledTimes(2);
    expect(toolLabels()).toEqual(['Every tool', 'find']);
  });

  it('reads no more once the page is gone', async () => {
    const m = await mountWithClock();
    m.push(callRow({ id: 'n1', tool: 'count' }));
    cleanup();
    await advance(2000);
    expect(m.listCallFacets).toHaveBeenCalledTimes(1);
  });
});

describe('All activity: the grid', () => {
  it('is a grid with a header row a screen reader reads, and a row count that includes it', async () => {
    mount({ rows: calls(3) });
    await waitFor(() => expect(gridRows()).toHaveLength(3));
    const grid = screen.getByRole('grid');
    expect(grid.getAttribute('aria-rowcount')).toBe('4');
    const rows = within(grid).getAllByRole('row');
    expect(rows).toHaveLength(4);
    expect(rows[0]!.getAttribute('aria-rowindex')).toBe('1');
    expect(rows[0]!.closest('[aria-hidden]')).toBeNull();
    expect(gridRows().map((r) => r.getAttribute('aria-rowindex'))).toEqual(['2', '3', '4']);
    for (const cell of within(grid).getAllByRole('gridcell')) expect(cell.closest('[role="row"]')).not.toBeNull();
    // The rows sit in one group of the grid, not in a list.
    expect(screen.getByTestId('activity-scroll').getAttribute('role')).toBe('rowgroup');
    expect(screen.getByTestId('activity-scroll').closest('[role="grid"]')).toBe(grid);
  });

  it('fills the page it is given rather than sizing itself to its rows', async () => {
    mount({ rows: calls(3) });
    await waitFor(() => expect(gridRows()).toHaveLength(3));
    const list = screen.getByTestId('activity-scroll');
    expect(list.style.height).toBe('');
    expect(list.style.flex).not.toBe('');
    expect(screen.getByTestId('agents-page-activity').style.flex).not.toBe('');
  });

  it('keeps a row\'s element for its call when a newer one arrives above it', async () => {
    const m = mount({ rows: calls(3) });
    await waitFor(() => expect(gridRows()).toHaveLength(3));
    const element = rowOf('k0001');
    m.push(callRow({ id: 'newest', ts: new Date().toISOString() }));
    expect(gridRows().map((r) => r.dataset.callId)).toEqual(['newest', 'k0000', 'k0001', 'k0002']);
    expect(rowOf('k0001')).toBe(element);
  });

  it('starts the active row at the top again for another filter', async () => {
    const m = mount({ rows: calls(5), page: { kind: 'activity', tool: 'find' } });
    await waitFor(() => expect(gridRows()).toHaveLength(5));
    const grid = screen.getByRole('grid');
    fireEvent.keyDown(grid, { key: 'End' });
    expect(grid.getAttribute('aria-activedescendant')).toBe('activity-row-4');
    m.rerender({ kind: 'activity', tool: 'count' });
    await waitFor(() => expect(m.queries.at(-1)).toMatchObject({ tool: 'count' }));
    await waitFor(() => expect(gridRows()).toHaveLength(5));
    expect(screen.getByRole('grid').getAttribute('aria-activedescendant')).toBe('activity-row-0');
  });

  it('counts a header row and no data rows for an empty log, and says so', async () => {
    mount();
    expect(await screen.findByText('No Agent call matches these filters.')).toBeTruthy();
    expect(screen.getByRole('grid').getAttribute('aria-rowcount')).toBe('1');
  });

  it('is one tab stop that names the active row, and arrows move it, Home and End jump', async () => {
    mount({ rows: calls(5) });
    await waitFor(() => expect(gridRows()).toHaveLength(5));
    const grid = screen.getByRole('grid');
    expect(grid.getAttribute('tabindex')).toBe('0');
    const active = () => document.getElementById(grid.getAttribute('aria-activedescendant')!)!.dataset.callId;
    expect(active()).toBe('k0000');
    fireEvent.keyDown(grid, { key: 'ArrowDown' });
    expect(active()).toBe('k0001');
    fireEvent.keyDown(grid, { key: 'ArrowDown' });
    expect(active()).toBe('k0002');
    fireEvent.keyDown(grid, { key: 'ArrowUp' });
    expect(active()).toBe('k0001');
    fireEvent.keyDown(grid, { key: 'End' });
    expect(active()).toBe('k0004');
    fireEvent.keyDown(grid, { key: 'Home' });
    expect(active()).toBe('k0000');
    // Rows are not tab stops of their own: the grid is.
    for (const r of gridRows()) expect(r.getAttribute('tabindex')).toBeNull();
  });

  describe('when calls are pushed live', () => {
    const active = () => document.getElementById(screen.getByRole('grid').getAttribute('aria-activedescendant')!)!.dataset.callId;
    const waitRows = (n: number) => waitFor(() => expect(screen.getByRole('grid').getAttribute('aria-rowcount')).toBe(String(n + 1)));
    const live = (id: string) => callRow({ id, ts: new Date().toISOString() });

    it('keeps the active row on its call, so Enter still opens the call that was highlighted', async () => {
      const m = mount({ rows: calls(6) });
      await waitRows(6);
      const grid = screen.getByRole('grid');
      fireEvent.keyDown(grid, { key: 'ArrowDown' });
      fireEvent.keyDown(grid, { key: 'ArrowDown' });
      expect(active()).toBe('k0002');
      m.push(live('n1'));
      m.push(live('n2'));
      await waitRows(8);
      expect(active()).toBe('k0002');
      expect(grid.getAttribute('aria-activedescendant')).toBe(rowOf('k0002').id);
      fireEvent.keyDown(grid, { key: 'Enter' });
      expect(rowOf('k0002').getAttribute('aria-expanded')).toBe('true');
      expect(rowOf('n1').getAttribute('aria-expanded')).toBe('false');
    });

    it('keeps the highlight on the call while the grid has focus, the top call included', async () => {
      const m = mount({ rows: calls(4) });
      await waitRows(4);
      const grid = screen.getByRole('grid');
      fireEvent.focus(grid);
      expect(rowOf('k0000').style.outline).not.toBe('');
      m.push(live('n1'));
      await waitRows(5);
      expect(active()).toBe('k0000');
      expect(rowOf('k0000').style.outline).not.toBe('');
      expect(rowOf('n1').style.outline).toBe('');
    });

    it('starts the next arrow from the followed row', async () => {
      const m = mount({ rows: calls(6) });
      await waitRows(6);
      const grid = screen.getByRole('grid');
      fireEvent.keyDown(grid, { key: 'ArrowDown' });
      m.push(live('n1'));
      await waitRows(7);
      fireEvent.keyDown(grid, { key: 'ArrowDown' });
      expect(active()).toBe('k0002');
    });

    it('leaves an untouched grid on its newest call, not on the call it first showed', async () => {
      const m = mount({ rows: calls(4) });
      await waitRows(4);
      m.push(live('n1'));
      await waitRows(5);
      expect(active()).toBe('n1');
    });

    it('does not carry the active call over to another filter', async () => {
      const m = mount({ rows: calls(6), page: { kind: 'activity', tool: 'find' } });
      await waitRows(6);
      fireEvent.keyDown(screen.getByRole('grid'), { key: 'ArrowDown' });
      fireEvent.keyDown(screen.getByRole('grid'), { key: 'ArrowDown' });
      m.rerender({ kind: 'activity', tool: 'count' });
      await waitFor(() => expect(m.queries.some((q) => q.tool === 'count')).toBe(true));
      await waitRows(6);
      expect(active()).toBe('k0000');
    });

    it('does not take the active call over a filter change that lists the same call lower', async () => {
      const all = calls(8);
      const m = mount({
        rows: all,
        page: { kind: 'activity', tool: 'find' },
        rowsFor: (q) => (q.tool === 'count' ? [all[7]!.id === 'k0007' ? { ...all[7]!, id: 'x1', ts: ago(0.1) } : all[7]!, { ...all[7]!, id: 'x2', ts: ago(0.2) }, all[0]!, all[1]!] : all),
      });
      await waitRows(8);
      fireEvent.focus(screen.getByRole('grid'));
      expect(active()).toBe('k0000');
      m.rerender({ kind: 'activity', tool: 'count' });
      await waitFor(() => expect(m.queries.some((q) => q.tool === 'count')).toBe(true));
      await waitRows(4);
      // The list is another list: the call that was active (k0000, now third) is not followed.
      expect(active()).toBe('x1');
    });

    it('holds the scroll offset by the height of the rows pushed above a list scrolled down, and not at the top', async () => {
      const m = mount({ rows: calls(80) });
      await waitFor(() => expect(gridRows().length).toBeGreaterThan(0));
      const scroller = screen.getByTestId('activity-scroll');
      m.push(live('top1'));
      await waitFor(() => expect(screen.getByRole('grid').getAttribute('aria-rowcount')).toBe('52'));
      expect(scroller.scrollTop).toBe(0);
      scroller.scrollTop = 200;
      m.push(live('n1'));
      m.push(live('n2'));
      await waitFor(() => expect(screen.getByRole('grid').getAttribute('aria-rowcount')).toBe('54'));
      expect(scroller.scrollTop).toBe(200 + 2 * 34);
    });

    it('does not move the scroll offset when older rows are added below', async () => {
      const m = mount({ rows: calls(120) });
      await waitFor(() => expect(screen.getByRole('grid').getAttribute('aria-rowcount')).toBe('51'));
      const scroller = screen.getByTestId('activity-scroll');
      scroller.scrollTop = 200;
      fireEvent.keyDown(screen.getByRole('grid'), { key: 'End' });
      await waitFor(() => expect(m.queries.some((q) => q.before)).toBe(true));
      await waitFor(() => expect(screen.getByRole('grid').getAttribute('aria-rowcount')).toBe('101'));
      expect(scroller.scrollTop).toBe(200);
    });
  });

  it('opens and closes the active row\'s detail with Enter and Space, and says so on the row', async () => {
    mount({ rows: calls(3) });
    await waitFor(() => expect(gridRows()).toHaveLength(3));
    const grid = screen.getByRole('grid');
    fireEvent.keyDown(grid, { key: 'ArrowDown' });
    fireEvent.keyDown(grid, { key: 'Enter' });
    expect(rowOf('k0001').getAttribute('aria-expanded')).toBe('true');
    expect(within(rowOf('k0001')).getByTestId('activity-detail')).toBeTruthy();
    expect(rowOf('k0000').getAttribute('aria-expanded')).toBe('false');
    fireEvent.keyDown(grid, { key: ' ' });
    expect(rowOf('k0001').getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('activity-detail')).toBeNull();
    fireEvent.keyDown(grid, { key: ' ' });
    expect(rowOf('k0001').getAttribute('aria-expanded')).toBe('true');
  });

  it('leaves Enter and Space to a button inside a row, and opens no detail for it', async () => {
    mount({ rows: calls(2) });
    await waitFor(() => expect(gridRows()).toHaveLength(2));
    const button = within(rowOf('k0000')).getByRole('button');
    fireEvent.keyDown(button, { key: 'Enter' });
    expect(rowOf('k0000').getAttribute('aria-expanded')).toBe('false');
    fireEvent.keyDown(button, { key: ' ' });
    expect(rowOf('k0000').getAttribute('aria-expanded')).toBe('false');
  });

  it('puts only the active row\'s Agent button in the Tab order', async () => {
    mount({ rows: calls(3) });
    await waitFor(() => expect(gridRows()).toHaveLength(3));
    const tabbable = () => gridRows().filter((r) => within(r).getByRole('button').getAttribute('tabindex') === '0').map((r) => r.dataset.callId);
    expect(tabbable()).toEqual(['k0000']);
    fireEvent.keyDown(screen.getByRole('grid'), { key: 'ArrowDown' });
    expect(tabbable()).toEqual(['k0001']);
  });

  it('makes a clicked row the active one, so the next arrow continues from it', async () => {
    mount({ rows: calls(4) });
    await waitFor(() => expect(gridRows()).toHaveLength(4));
    fireEvent.click(rowOf('k0002'));
    const grid = screen.getByRole('grid');
    expect(document.getElementById(grid.getAttribute('aria-activedescendant')!)!.dataset.callId).toBe('k0002');
    fireEvent.keyDown(grid, { key: 'ArrowDown' });
    expect(document.getElementById(grid.getAttribute('aria-activedescendant')!)!.dataset.callId).toBe('k0003');
  });

  it('outlines the active row while the grid has focus, and no row once it has not', async () => {
    mount({ rows: calls(3) });
    await waitFor(() => expect(gridRows()).toHaveLength(3));
    const grid = screen.getByRole('grid');
    expect(rowOf('k0000').style.outline).toBe('');
    fireEvent.focus(grid);
    expect(rowOf('k0000').style.outline).toContain('solid');
    expect(rowOf('k0001').style.outline).toBe('');
    fireEvent.blur(grid);
    expect(rowOf('k0000').style.outline).toBe('');
  });

  it('renders a window of 2,000 rows, not all of them', async () => {
    const all = calls(2000);
    const m = mount({ rows: all.slice(0, 50) });
    await waitFor(() => expect(gridRows().length).toBeGreaterThan(0));
    // Everything older is pushed live: 2,000 rows in the list.
    act(() => {
      for (const row of all.slice(50)) m.push(row);
    });
    const grid = screen.getByRole('grid');
    expect(grid.getAttribute('aria-rowcount')).toBe('2001');
    expect(gridRows().length).toBeGreaterThan(0);
    expect(gridRows().length).toBeLessThan(100);
  });

  it('reaches the last of 2,000 rows by keyboard, rendering it', async () => {
    const all = calls(2000);
    const m = mount({ rows: all.slice(0, 50) });
    await waitFor(() => expect(gridRows().length).toBeGreaterThan(0));
    act(() => {
      for (const row of all.slice(50)) m.push(row);
    });
    const grid = screen.getByRole('grid');
    fireEvent.keyDown(grid, { key: 'End' });
    // One instant: the list reads its window again when the head refresh (250 ms) lands, and jsdom has no
    // `scrollTo` to keep the offset the End key set, so a slow run must not look at the window in two steps.
    await waitFor(() => {
      const last = gridRows().find((r) => r.dataset.callId === 'k1999');
      expect(last).toBeDefined();
      expect(gridRows().length).toBeLessThan(100);
      expect(grid.getAttribute('aria-activedescendant')).toBe(last!.id);
    });
  });

  it('keeps the last row in view through the head refresh that follows the live calls', async () => {
    // jsdom lays nothing out. This gives the list what Chromium gives it: an element that scrolls (`scrollTo`) and has a height
    // and a scroll height, which the list's own settling after End clamps the offset to. Without them it settles back to the top.
    const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
    const scroller = (el: HTMLElement) => el.dataset.testid === 'activity-scroll';
    const define = (name: string, value: PropertyDescriptor) => Object.defineProperty(proto, name, { configurable: true, ...value });
    define('scrollTo', {
      writable: true,
      value(this: HTMLElement, options: ScrollToOptions) {
        if (options.top !== undefined) this.scrollTop = options.top;
        this.dispatchEvent(new Event('scroll'));
      },
    });
    const shown = 5;
    define('clientHeight', { get: function (this: HTMLElement) { return scroller(this) ? shown * 34 : 0; } });
    define('scrollHeight', {
      get: function (this: HTMLElement) {
        return scroller(this) ? (Number(screen.getByRole('grid').getAttribute('aria-rowcount')) - 1) * 34 : 0;
      },
    });
    try {
      // Only the fake clock moves: no real time can fire the 250 ms head refresh or a frame before the test asks for it.
      vi.useFakeTimers();
      const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
      const all = calls(2000);
      const m = mount({ rows: all.slice(0, 50) });
      await tick(0);
      expect(gridRows().length).toBeGreaterThan(0);
      act(() => {
        for (const row of all.slice(50)) m.push(row);
      });
      const grid = screen.getByRole('grid');
      const last = () => gridRows().find((r) => r.dataset.callId === 'k1999');
      fireEvent.keyDown(grid, { key: 'End' });
      // The list settles on the last row over a few frames, well inside the refresh's 250 ms.
      await tick(100);
      expect(last()).toBeDefined();
      expect(grid.getAttribute('aria-activedescendant')).toBe(last()!.id);
      const readsBefore = m.listCalls.mock.calls.length;
      // The pushed rows wait 250 ms for their requests: the head is read again and the rows are merged.
      await tick(300);
      expect(m.listCalls.mock.calls.length).toBeGreaterThan(readsBefore);
      expect(last()).toBeDefined();
      expect(gridRows().length).toBeLessThan(100);
      expect(grid.getAttribute('aria-activedescendant')).toBe(last()!.id);
    } finally {
      for (const name of ['scrollTo', 'clientHeight', 'scrollHeight']) delete proto[name];
    }
  });
});

describe('All activity: older rows', () => {
  const log = calls(120);

  it('reads the next page when the end of the loaded rows comes into view', async () => {
    const m = mount({ rows: log });
    await waitFor(() => expect(screen.getByRole('grid').getAttribute('aria-rowcount')).toBe('51'));
    expect(m.queries).toHaveLength(1);
    fireEvent.keyDown(screen.getByRole('grid'), { key: 'End' });
    await waitFor(() => expect(screen.getByRole('grid').getAttribute('aria-rowcount')).toBe('101'));
    expect(m.queries[1]).toMatchObject({ outcome: 'all', limit: 50, before: { id: 'k0049' } });
  });

  it('reads no older page while the end is far, and asks once for one row count', async () => {
    const m = mount({ rows: log });
    await waitFor(() => expect(screen.getByRole('grid').getAttribute('aria-rowcount')).toBe('51'));
    fireEvent.keyDown(screen.getByRole('grid'), { key: 'ArrowDown' });
    await act(async () => {});
    expect(m.queries).toHaveLength(1);
  });

  it('keeps Load older, which reads the next page by hand', async () => {
    const m = mount({ rows: log });
    await waitFor(() => expect(screen.getByRole('grid').getAttribute('aria-rowcount')).toBe('51'));
    fireEvent.click(screen.getByRole('button', { name: 'Load older' }));
    await waitFor(() => expect(screen.getByRole('grid').getAttribute('aria-rowcount')).toBe('101'));
    expect(m.queries[1]).toMatchObject({ before: { id: 'k0049' } });
  });

  it('says it could not load older calls, keeps what is shown, and Retry reads them again', async () => {
    let failing = true;
    const m = mount({ rows: log, gate: (q) => (q.before && failing ? Promise.reject(new Error('database is locked')) : undefined) });
    await waitFor(() => expect(screen.getByRole('grid').getAttribute('aria-rowcount')).toBe('51'));
    fireEvent.click(screen.getByRole('button', { name: 'Load older' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Could not load older calls.');
    // The rows already read stay, and the failure is no empty page: the log is not taken for exhausted.
    expect(screen.getByRole('grid').getAttribute('aria-rowcount')).toBe('51');
    failing = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.getByRole('grid').getAttribute('aria-rowcount')).toBe('101'));
    expect(screen.queryByText('Could not load older calls.')).toBeNull();
    expect(m.queries.filter((q) => q.before)).toHaveLength(2);
  });

  it('stops reading older rows once a page comes back empty', async () => {
    const m = mount({ rows: calls(3) });
    await waitFor(() => expect(gridRows()).toHaveLength(3));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Load older' })).toBeNull());
    const reads = m.queries.length;
    await act(async () => {});
    expect(m.queries).toHaveLength(reads);
  });
});

describe('All activity: the Agents tab around it', () => {
  it('lets the table fill the panel and scroll itself, where every other page scrolls the panel', () => {
    installAtelierMock({ agentAccess: {} });
    const props = {
      state: agentState(),
      connections: [],
      onNavigate: () => {},
      onRefine: () => {},
      views: new Map(),
      onViewChange: () => {},
      openConnection: () => {},
      connectDrafts: new Map(),
      onConnectAction: () => {},
      activity: new Map(),
      onOpenQuery: () => {},
    };
    const view = render(<AgentsTab page={{ kind: 'activity' }} {...(props as unknown as Omit<ComponentProps<typeof AgentsTab>, 'page'>)} />);
    expect(screen.getByTestId('agents-tab-panel').style.overflow).toBe('hidden');
    view.rerender(<AgentsTab page={{ kind: 'setup' }} {...(props as unknown as Omit<ComponentProps<typeof AgentsTab>, 'page'>)} />);
    expect(screen.getByTestId('agents-tab-panel').style.overflow).toBe('auto');
  });
});

describe('All activity: a filter change while older rows are being read', () => {
  it('still reads the new filter\'s older rows when the old filter\'s read is out', async () => {
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const log = calls(120);
    // Only the older read of the first filter (tool find) is held.
    let releaseNew: () => void = () => {};
    const heldNew = new Promise<void>((resolve) => {
      releaseNew = resolve;
    });
    const m = mount({
      rows: log,
      page: { kind: 'activity', tool: 'find' },
      gate: (q) => (q.before ? (q.tool === 'find' ? held : heldNew) : undefined),
    });
    await waitFor(() => expect(screen.getByRole('grid').getAttribute('aria-rowcount')).toBe('51'));
    fireEvent.keyDown(screen.getByRole('grid'), { key: 'End' });
    await waitFor(() => expect(m.queries.some((q) => q.before && q.tool === 'find')).toBe(true));
    m.rerender({ kind: 'activity', tool: 'count' });
    await waitFor(() => expect(m.queries.some((q) => !q.before && q.tool === 'count')).toBe(true));
    await waitFor(() => expect(screen.getByRole('grid').getAttribute('aria-rowcount')).toBe('51'));
    fireEvent.keyDown(screen.getByRole('grid'), { key: 'End' });
    // The old filter's read is still held, and the new one's goes out all the same.
    await waitFor(() => expect(m.queries.some((q) => q.before && q.tool === 'count')).toBe(true));
    // The old filter's read ends while the new one's is still out: that must not free the new one's mark.
    await act(async () => release());
    m.push(callRow({ id: 'live', ts: new Date().toISOString(), tool: 'count' }));
    fireEvent.keyDown(screen.getByRole('grid'), { key: 'Home' });
    fireEvent.keyDown(screen.getByRole('grid'), { key: 'End' });
    await act(async () => {});
    expect(m.queries.filter((q) => q.before && q.tool === 'count')).toHaveLength(1);
    await act(async () => releaseNew());
    await waitFor(() => expect(screen.getByRole('grid').getAttribute('aria-rowcount')).toBe('102'));
  });

  it('asks again once a read is possible, when the first ask found one already out', async () => {
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const m = mount({ rows: calls(120), gate: (q) => (q.before ? held : undefined) });
    await waitFor(() => expect(screen.getByRole('grid').getAttribute('aria-rowcount')).toBe('51'));
    fireEvent.keyDown(screen.getByRole('grid'), { key: 'End' });
    await waitFor(() => expect(m.queries.filter((q) => q.before)).toHaveLength(1));
    // Held: the row count and the rendered range change again, and no second read goes out beside the first.
    m.push(callRow({ id: 'live', ts: new Date().toISOString() }));
    fireEvent.keyDown(screen.getByRole('grid'), { key: 'Home' });
    fireEvent.keyDown(screen.getByRole('grid'), { key: 'End' });
    await act(async () => {});
    expect(m.queries.filter((q) => q.before)).toHaveLength(1);
    await act(async () => release());
    await waitFor(() => expect(screen.getByRole('grid').getAttribute('aria-rowcount')).toBe('102'));
  });
});

describe('All activity: the filter row', () => {
  it('names the Agent, Connection, Tool, Outcome and Time filters, in that order (X30 §19.6)', () => {
    mount();
    for (const label of ['Agent', 'Connection', 'Tool', 'Time']) expect(screen.getByLabelText(label)).toBeTruthy();
    expect(within(screen.getByLabelText('Outcome')).getAllByRole('radio')).toHaveLength(4);
    const order = [screen.getByLabelText('Agent'), screen.getByLabelText('Connection'), screen.getByLabelText('Tool'), screen.getByLabelText('Outcome'), screen.getByLabelText('Time')];
    for (let i = 1; i < order.length; i++) {
      expect(order[i - 1]!.compareDocumentPosition(order[i]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });
});

describe('All activity: put back where it was left, as older rows arrive (X30 §5.0)', () => {
  let restoreDom: () => void;
  beforeEach(() => {
    restoreDom = installScrollClamp();
    // The list is as tall as the rows it holds, ten pixels each.
    setScrollLimit('activity-scroll', () => (Number(screen.queryByRole('grid')?.getAttribute('aria-rowcount') ?? 1) - 1) * 10);
  });
  afterEach(() => restoreDom());

  const rowCount = () => screen.getByRole('grid').getAttribute('aria-rowcount');
  const saved = { tableScrollTop: 1000 };

  it('reads older rows until the saved offset is within the list', async () => {
    mount({ rows: calls(120), view: saved });
    await waitFor(() => expect(screen.getByTestId('activity-scroll').scrollTop).toBe(500));
    expect(rowCount()).toBe('51');
    fireEvent.keyDown(screen.getByRole('grid'), { key: 'End' });
    await waitFor(() => expect(screen.getByTestId('activity-scroll').scrollTop).toBe(1000));
    expect(rowCount()).toBe('101');
  });

  it('stops when a read of older rows fails, and a live call then does not move the list', async () => {
    const m = mount({ rows: calls(120), view: saved, gate: (q) => (q.before ? Promise.reject(new Error('older')) : undefined) });
    await waitFor(() => expect(screen.getByTestId('activity-scroll').scrollTop).toBe(500));
    fireEvent.keyDown(screen.getByRole('grid'), { key: 'End' });
    await screen.findByText('Could not load older calls.');
    expect(screen.getByTestId('activity-scroll').scrollTop).toBe(500);
    setScrollLimit('activity-scroll', 100000);
    m.push(callRow({ id: 'live1', ts: new Date().toISOString() }));
    await waitFor(() => expect(rowCount()).toBe('52'));
    // A live call pushed above moves the list down by its row, as it does for any list that is scrolled.
    expect(screen.getByTestId('activity-scroll').scrollTop).toBe(500 + 34);
  });

  it('stops at the first scroll the user makes', async () => {
    const m = mount({ rows: calls(120), view: saved });
    await waitFor(() => expect(screen.getByTestId('activity-scroll').scrollTop).toBe(500));
    const list = screen.getByTestId('activity-scroll');
    list.scrollTop = 200;
    fireEvent.scroll(list);
    setScrollLimit('activity-scroll', 100000);
    m.push(callRow({ id: 'live2', ts: new Date().toISOString() }));
    await waitFor(() => expect(rowCount()).toBe('52'));
    expect(screen.getByTestId('activity-scroll').scrollTop).toBe(200 + 34);
  });
});
