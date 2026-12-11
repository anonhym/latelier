// X30 §5.3 and §5.1: an Agent's page (its sessions paged with Show more, and
// its menu), and All activity with its filters.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '../helpers/render';
import { connectionFixture, installAtelierMock, uninstallAtelierMock } from '../helpers/atelierMock';
import { agentState, liveSession, token } from '../helpers/agentsWorkspace';
import { seedSessions, sessionsFake } from '../helpers/agentSessionsFake';
import { notifications } from '@mantine/notifications';
import { AgentPage } from '../../src/features/agents/AgentPage';
import { AllActivityPage } from '../../src/features/agents/AllActivityPage';
import type { AgentsPage } from '../../src/features/agents/agentsPage';
import type { AgentAccessState, AgentCallsQuery, AgentSessionRow, AgentSessionsQuery } from '@shared/types';

afterEach(() => {
  uninstallAtelierMock();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const at = (m: number) => new Date(Date.UTC(2026, 10, 27, 10, 0) - m * 60_000).toISOString();

const row = (id: string, startedMinAgo: number, over: Partial<AgentSessionRow> = {}): AgentSessionRow => ({
  id,
  tokenId: 't1',
  tokenName: 'laptop-claude',
  clientName: 'claude-code',
  clientVersion: '2',
  folder: '~/Projects/shop-api',
  startedAt: at(startedMinAgo),
  endedAt: at(startedMinAgo - 5),
  endReason: 'client-closed',
  callCount: 4,
  refusedCount: 0,
  failedCount: 0,
  lastCallAt: null,
  ...over,
});

const TOKEN = token('t1', 'laptop-claude', { createdAt: '2026-11-01T00:00:00.000Z' });

function mountAgent(pages: AgentSessionRow[][], state = agentState({ tokens: [TOKEN] })) {
  const queries: AgentSessionsQuery[] = [];
  const listSessions = vi.fn(async (q: AgentSessionsQuery) => {
    queries.push(q);
    const index = q.before ? pages.findIndex((p) => p.some((r) => r.id === q.before!.id)) + 1 : 0;
    return pages[index] ?? [];
  });
  const copySetup = vi.fn(async ({ id }: { id: string }) => ({ tokenId: id, copiedAt: '2026-11-27T10:00:00.000Z' }));
  const renameToken = vi.fn(async ({ id, name }: { id: string; name: string }) => ({ ...TOKEN, id, name }));
  const revokeToken = vi.fn(async () => ({ ok: true as const }));
  installAtelierMock({ agentAccess: { listSessions, copySetup, renameToken, revokeToken } });
  const onNavigate = vi.fn<(p: AgentsPage) => void>();
  render(<AgentPage page={{ kind: 'agent', tokenId: 't1' }} state={state} onNavigate={onNavigate} />);
  return { queries, copySetup, renameToken, revokeToken, onNavigate };
}

describe('the Agent page', () => {
  it('shows the name, when it was created and last used, and its sessions', async () => {
    const live = liveSession({ id: 'live', tokenId: 't1' });
    mountAgent([[row('live', 1, { endedAt: null, endReason: null }), row('old', 60)]], agentState({ tokens: [{ ...TOKEN, lastUsedAt: new Date().toISOString() }], sessions: [live] }));
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('laptop-claude');
    expect(screen.getByTestId('agent-page-dates').textContent).toMatch(/^Created .* · last used just now$/);
    await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(2));
    const [first, second] = screen.getAllByTestId('agent-page-session');
    expect(first!.dataset.live).toBe('true');
    expect(first!.textContent).toContain('live · since');
    expect(second!.dataset.live).toBeUndefined();
    expect(second!.textContent).toContain('the client closed it');
  });

  it('says when it was never used', () => {
    mountAgent([[]]);
    expect(screen.getByTestId('agent-page-dates').textContent).toContain('never used');
  });

  it('pages with Show more until a page comes back empty, even after a short one', async () => {
    const m = mountAgent([[row('a', 10), row('b', 20)], [row('c', 30)]]);
    await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(2));
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(3));
    expect(m.queries[1]).toMatchObject({ tokenId: 't1', includeEnded: true, before: { id: 'b', key: at(20) } });
    // A short page is not the end: Show more stays until an empty one.
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull());
    expect(screen.getAllByTestId('agent-page-session')).toHaveLength(3);
  });

  it('opens a session on its page, with the Agent known', async () => {
    const m = mountAgent([[row('a', 10)]]);
    fireEvent.click(within((await screen.findAllByTestId('agent-page-session'))[0]!).getByRole('button'));
    expect(m.onNavigate).toHaveBeenCalledWith(expect.objectContaining({ kind: 'session', sessionId: 'a', tokenId: 't1', agentName: 'laptop-claude' }));
  });

  it('renames through its dialog', async () => {
    const m = mountAgent([[]]);
    fireEvent.click(screen.getByRole('button', { name: 'Rename…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Rename “laptop-claude”' });
    fireEvent.change(within(dialog).getByLabelText('Agent name'), { target: { value: '  ci-runner ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Rename' }));
    await waitFor(() => expect(m.renameToken).toHaveBeenCalledWith({ id: 't1', name: 'ci-runner' }));
  });

  it('copies the setup again for a chosen client', async () => {
    const m = mountAgent([[]]);
    fireEvent.click(screen.getByRole('button', { name: 'Copy setup again…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Copy setup again for “laptop-claude”' });
    expect(dialog.textContent).toContain('ends its live sessions');
    fireEvent.change(within(dialog).getByLabelText('Client'), { target: { value: 'cursor' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Copy setup' }));
    await waitFor(() => expect(m.copySetup).toHaveBeenCalledWith({ id: 't1', client: 'cursor' }));
  });

  it('revokes only after the app confirm', async () => {
    const m = mountAgent([[]]);
    fireEvent.click(screen.getByRole('button', { name: 'Revoke…' }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Revoke “laptop-claude”?' })).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(m.revokeToken).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Revoke…' }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Revoke “laptop-claude”?' })).getByRole('button', { name: 'Revoke' }));
    await waitFor(() => expect(m.revokeToken).toHaveBeenCalledWith({ id: 't1' }));
  });

  it('says so for an Agent that no longer exists', () => {
    mountAgent([[]], agentState({ tokens: [] }));
    expect(screen.getByTestId('agents-page-agent').textContent).toContain('no longer exists');
  });
});

/** Sessions at scale (X30 §19.3): paging, sort, filters, counts, the live merge, failed reads and clearing. */
describe('the Agent page over many sessions', () => {
  afterEach(() => notifications.clean());

  /** Every fifth session has calls; the rest ended with none. 300 sessions: 240 empty. */
  const many = () => seedSessions(300, (i) => (i % 5 === 0 ? { callCount: 2 + (i % 7), lastCallAt: undefined } : { callCount: 0 }));
  const withCounts = (total: number, empty: number, sessions: AgentAccessState['sessions'] = []) =>
    agentState({ tokens: [{ ...TOKEN, sessionCount: total, emptySessionCount: empty }], sessions });

  function mountMany(rows: AgentSessionRow[], state: AgentAccessState = withCounts(300, 240), extra: Parameters<typeof installAtelierMock>[0] = {}) {
    const fake = sessionsFake(rows);
    installAtelierMock({ agentAccess: { listSessions: fake.listSessions, getSession: fake.getSession, ...(extra.agentAccess ?? {}) } });
    const onNavigate = vi.fn<(p: AgentsPage) => void>();
    const view = render(<AgentPage page={{ kind: 'agent', tokenId: 't1' }} state={state} onNavigate={onNavigate} />);
    const rerender = (next: AgentAccessState) =>
      view.rerender(<AgentPage page={{ kind: 'agent', tokenId: 't1' }} state={next} onNavigate={onNavigate} />);
    return { fake, onNavigate, rerender };
  }
  const ids = () => screen.getAllByTestId('agent-page-session').map((el) => within(el).getByTestId('agent-page-session-id').textContent);

  it('hides empty sessions by default, says how many it hides, and pages the rest without gaps or repeats', async () => {
    const m = mountMany(many());
    await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(20));
    expect(m.fake.queries[0]).toEqual({ tokenId: 't1', includeEnded: true, sort: 'started', hideEmpty: true, hasProblems: false, limit: 20 });
    expect((screen.getByRole('checkbox', { name: 'Hide empty sessions' }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByTestId('agent-sessions-count').textContent).toBe('300 sessions · 240 empty hidden');
    for (let page = 2; page <= 3; page++) {
      fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
      await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(20 * page));
    }
    const shown = ids();
    expect(new Set(shown).size).toBe(60);
    // The 60 newest sessions with calls: every fifth of the 300, in order.
    expect(shown).toEqual(Array.from({ length: 60 }, (_, i) => `s${String(i * 5).padStart(4, '0')}`));
    expect(m.fake.queries[2]!.before).toEqual({ key: seedSessions(300)[195]!.startedAt, id: 's0195' });
  });

  it('shows the empty sessions and drops the hidden count when Hide empty sessions is turned off', async () => {
    const m = mountMany(many());
    await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(20));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Hide empty sessions' }));
    await waitFor(() => expect(m.fake.queries.at(-1)).toMatchObject({ hideEmpty: false, sort: 'started' }));
    await waitFor(() => expect(ids()[1]).toBe('s0001'));
    expect(screen.getByTestId('agent-sessions-count').textContent).toBe('300 sessions');
  });

  it('reads the first page again for each sort, and pages by the call count as a number under Calls', async () => {
    const m = mountMany(many());
    await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(20));
    expect([...(screen.getByLabelText('Sort by') as HTMLSelectElement).options].map((o) => o.textContent)).toEqual(['Started', 'Last call', 'Calls']);
    fireEvent.change(screen.getByLabelText('Sort by'), { target: { value: 'calls' } });
    await waitFor(() => expect(m.fake.queries.at(-1)).toMatchObject({ sort: 'calls', hideEmpty: true }));
    await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(20));
    const counts = () => screen.getAllByTestId('agent-page-session-counts').map((el) => Number.parseInt(el.textContent!, 10));
    expect(counts()).toEqual([...counts()].sort((a, b) => b - a));
    expect(m.fake.queries.at(-1)!.before).toBeUndefined();
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(40));
    const cursor = m.fake.queries.at(-1)!.before!;
    expect(typeof cursor.key).toBe('number');
    expect(cursor.key).toBe(counts()[19]);
    expect(new Set(ids()).size).toBe(40);
    fireEvent.change(screen.getByLabelText('Sort by'), { target: { value: 'lastCall' } });
    await waitFor(() => expect(m.fake.queries.at(-1)).toMatchObject({ sort: 'lastCall' }));
    await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(20));
  });

  it('filters by folder 250 ms after typing stops, trimmed, and starts again at the first page', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const rows = seedSessions(60, (i) => (i % 2 === 0 ? { folder: '~/Projects/billing-api' } : {}));
    const m = mountMany(rows, withCounts(60, 0));
    await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(20));
    const before = m.fake.queries.length;
    fireEvent.change(screen.getByLabelText('Folder'), { target: { value: '  BILLING ' } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(m.fake.queries).toHaveLength(before);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    await waitFor(() => expect(m.fake.queries.at(-1)).toMatchObject({ folder: 'BILLING' }));
    await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(20));
    expect(screen.getAllByTestId('agent-page-session-where').every((el) => el.textContent === 'billing-api')).toBe(true);
    expect(screen.getByLabelText('Folder').getAttribute('maxlength')).toBe('256');
    // A cleared field sends no folder at all: main refuses an empty one.
    fireEvent.change(screen.getByLabelText('Folder'), { target: { value: '   ' } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    await waitFor(() => expect('folder' in m.fake.queries.at(-1)!).toBe(false));
  });

  it('asks only for sessions with a refusal or a failure under Only with problems', async () => {
    const rows = seedSessions(40, (i) => (i % 4 === 0 ? { refusedCount: 1 } : {}));
    const m = mountMany(rows, withCounts(40, 0));
    await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(20));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Only with problems' }));
    await waitFor(() => expect(m.fake.queries.at(-1)).toMatchObject({ hasProblems: true }));
    await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(10));
  });

  it('keeps the second page loaded and adds the new session on top when a session starts', async () => {
    const rows = seedSessions(100);
    const m = mountMany(rows, withCounts(100, 0));
    await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(20));
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(40));
    const loaded = ids();
    const fresh: AgentSessionRow = { ...seedSessions(1)[0]!, id: 'newer', startedAt: new Date(Date.UTC(2026, 10, 27, 10, 5)).toISOString(), endedAt: null, endReason: null, callCount: 0 };
    m.fake.rows.push(fresh);
    const reads = m.fake.queries.length;
    m.rerender(withCounts(101, 0, [liveSession({ id: 'newer', tokenId: 't1', startedAt: fresh.startedAt })]));
    // Not blanked while the head is read.
    expect(screen.getAllByTestId('agent-page-session')).toHaveLength(40);
    await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(41));
    expect(ids()).toEqual(['newer', ...loaded]);
    // One head read, the first page and no cursor.
    expect(m.fake.queries).toHaveLength(reads + 1);
    expect(m.fake.queries.at(-1)!.before).toBeUndefined();
    expect(screen.queryByText('Loading…')).toBeNull();
    // Show more goes on from the last page read.
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(61));
    expect(new Set(ids()).size).toBe(61);
  });

  it('drops a live session that ended with no call while empties are hidden, and keeps the loaded pages', async () => {
    const live: AgentSessionRow = { ...seedSessions(1)[0]!, id: 'live', startedAt: new Date(Date.UTC(2026, 10, 27, 11, 0)).toISOString(), endedAt: null, endReason: null, callCount: 0 };
    const m = mountMany([live, ...seedSessions(60)], withCounts(61, 0, [liveSession({ id: 'live', tokenId: 't1', startedAt: live.startedAt })]));
    await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(20));
    expect(ids()[0]).toBe('live');
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(40));
    m.fake.rows[0] = { ...live, endedAt: new Date(Date.UTC(2026, 10, 27, 11, 1)).toISOString(), endReason: 'client-closed' };
    m.rerender(withCounts(61, 1, []));
    await waitFor(() => expect(ids()).not.toContain('live'));
    expect(screen.getAllByTestId('agent-page-session')).toHaveLength(39);
  });

  it('reads by id a live session that ended below the first page, so its row ends and shows its counts', async () => {
    const t = (i: number) => new Date(Date.UTC(2026, 10, 27, 10, 0) - i * 60_000).toISOString();
    const rows = seedSessions(40).map((r) => (r.id === 's0025' ? { ...r, endedAt: null, endReason: null, callCount: 0, startedAt: t(25) } : r));
    const m = mountMany(rows, withCounts(40, 0, [liveSession({ id: 's0025', tokenId: 't1', startedAt: t(25) })]));
    await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(20));
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(40));
    const rowOf = () => screen.getAllByTestId('agent-page-session').find((el) => el.textContent!.includes('s0025'))!;
    expect(rowOf().dataset.live).toBe('true');
    // It ends with five calls: the head (the newest 20) does not list it.
    m.fake.rows = m.fake.rows.map((r) => (r.id === 's0025' ? { ...r, endedAt: new Date(Date.UTC(2026, 10, 27, 9, 50)).toISOString(), endReason: 'client-closed' as const, callCount: 5 } : r));
    m.rerender(withCounts(40, 0, []));
    await waitFor(() => expect(rowOf().dataset.live).toBeUndefined());
    expect(rowOf().textContent).toContain('the client closed it');
    expect(rowOf().textContent).toContain('5 calls');
    expect(m.fake.getSession).toHaveBeenCalledWith({ id: 's0025' });
    expect(screen.getAllByTestId('agent-page-session')).toHaveLength(40);
  });

  it('removes a session that ended below the first page and is gone from the log', async () => {
    const rows = seedSessions(40).map((r) => (r.id === 's0025' ? { ...r, endedAt: null, endReason: null } : r));
    const m = mountMany(rows, withCounts(40, 0, [liveSession({ id: 's0025', tokenId: 't1' })]));
    await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(20));
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(40));
    m.fake.rows = m.fake.rows.filter((r) => r.id !== 's0025');
    m.rerender(withCounts(39, 0, []));
    await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(39));
  });

  it('drops a head read made for a query that is no longer shown', async () => {
    const gate: { release: (rows: AgentSessionRow[]) => void } = { release: () => {} };
    const calls: AgentSessionsQuery[] = [];
    const listSessions = vi.fn(async (q: AgentSessionsQuery) => {
      calls.push(q);
      // The second read is the head read of the old sort: it is held back.
      if (calls.length === 2) return new Promise<AgentSessionRow[]>((resolve) => (gate.release = resolve));
      return q.sort === 'calls' ? [row('calls-first', 10, { callCount: 9 })] : [row('first', 10)];
    });
    installAtelierMock({ agentAccess: { listSessions } });
    const view = render(<AgentPage page={{ kind: 'agent', tokenId: 't1' }} state={agentState({ tokens: [TOKEN] })} onNavigate={() => {}} />);
    await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(1));
    view.rerender(<AgentPage page={{ kind: 'agent', tokenId: 't1' }} state={agentState({ tokens: [TOKEN], sessions: [liveSession({ id: 'x', tokenId: 't1' })] })} onNavigate={() => {}} />);
    await waitFor(() => expect(calls).toHaveLength(2));
    fireEvent.change(screen.getByLabelText('Sort by'), { target: { value: 'calls' } });
    await waitFor(() => expect(screen.getByTestId('agent-page-session-id').textContent).toBe('calls-fi'));
    await act(async () => gate.release([row('stale-head', 5)]));
    expect(screen.getAllByTestId('agent-page-session').map((el) => within(el).getByTestId('agent-page-session-id').textContent)).toEqual(['calls-fi']);
  });

  it("shows a session that comes again on a later page once, with its newest counts", async () => {
    // A live session's key moves between reads, so keyset paging can hand it out twice.
    const pages: AgentSessionRow[][] = [
      [row('a', 10, { callCount: 9 }), row('b', 20, { callCount: 5 })],
      [row('b', 20, { callCount: 11 }), row('c', 30, { callCount: 1 })],
    ];
    mountAgent(pages);
    await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(2));
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(3));
    const counts = screen.getAllByTestId('agent-page-session').map((el) => [within(el).getByTestId('agent-page-session-id').textContent, within(el).getByTestId('agent-page-session-counts').textContent]);
    expect(counts).toEqual([
      ['a', '9 calls · 0 refused · 0 failed'],
      ['b', '11 calls · 0 refused · 0 failed'],
      ['c', '1 call · 0 refused · 0 failed'],
    ]);
  });

  it('pages on from the last row a page held, not from where a merged row sorts', async () => {
    // Under Last call or Calls a live row's key moves, so a page can end with a row that sorts above its neighbours.
    const pages: AgentSessionRow[][] = [
      [row('a', 10, { callCount: 9 }), row('b', 20, { callCount: 5 })],
      [row('c', 30, { callCount: 1 }), row('a', 10, { callCount: 12 })],
      [row('d', 40, { callCount: 2 })],
    ];
    const queries: AgentSessionsQuery[] = [];
    installAtelierMock({ agentAccess: { listSessions: async (q) => (queries.push(q), pages[queries.length - 1] ?? []) } });
    render(<AgentPage page={{ kind: 'agent', tokenId: 't1' }} state={agentState({ tokens: [TOKEN] })} onNavigate={() => {}} />);
    await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(2));
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(3));
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(queries).toHaveLength(3));
    expect(queries[1]!.before!.id).toBe('b');
    expect(queries[2]!.before!.id).toBe('a');
    await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(4));
  });

  it('reads a live session\'s counts from the live list, which moves with each call', async () => {
    const live = liveSession({ id: 'live', tokenId: 't1', callCount: 7, refusedCount: 2, failedCount: 1 });
    const stored = row('live', 1, { endedAt: null, endReason: null, callCount: 3 });
    mountAgent([[stored]], agentState({ tokens: [TOKEN], sessions: [live] }));
    await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(1));
    expect(screen.getByTestId('agent-page-session-counts').textContent).toBe('7 calls · 2 refused · 1 failed');
  });

  /** A stored live session: no end yet, with the counts the log holds. */
  const open = (r: AgentSessionRow, over: Partial<AgentSessionRow> = {}): AgentSessionRow => ({ ...r, endedAt: null, endReason: null, ...over });
  const endOf = (r: AgentSessionRow, over: Partial<AgentSessionRow> = {}): AgentSessionRow => ({
    ...r,
    endedAt: new Date(Date.parse(r.startedAt) + 90_000).toISOString(),
    endReason: 'client-closed',
    ...over,
  });
  /**
   * The live session for a stored row, started when the row says. One whose start is newer than the row sorts above the pages
   * not read yet, so it counts as climbing and is read by id once the climb window (400 ms) ends: a slow run then makes extra reads.
   */
  const liveOf = (rows: readonly AgentSessionRow[]) => (id: string) =>
    liveSession({ id, tokenId: 't1', startedAt: rows.find((r) => r.id === id)!.startedAt });
  const idsText = () => screen.queryAllByTestId('agent-page-session').map((el) => within(el).getByTestId('agent-page-session-id').textContent);

  it('leaves out of a folder-filtered list a session of another folder that ended outside the head', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const shop = seedSessions(30);
    const other = open({ ...seedSessions(1)[0]!, id: 'other00', folder: '~/Work/billing', startedAt: new Date(Date.UTC(2026, 10, 27, 8, 0)).toISOString() });
    const m = mountMany([...shop, other], withCounts(31, 0, [liveSession({ id: 'other00', tokenId: 't1' })]));
    await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(20));
    fireEvent.change(screen.getByLabelText('Folder'), { target: { value: 'SHOP' } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    await waitFor(() => expect(m.fake.queries.at(-1)).toMatchObject({ folder: 'SHOP' }));
    await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(20));
    m.fake.rows = m.fake.rows.map((r) => (r.id === 'other00' ? endOf(r, { callCount: 2 }) : r));
    m.rerender(withCounts(31, 0, []));
    await waitFor(() => expect(m.fake.getSession).toHaveBeenCalledWith({ id: 'other00' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(idsText()).not.toContain('other00');
    expect(screen.getAllByTestId('agent-page-session')).toHaveLength(20);
  });

  it('does not show early a session that ended below the pages read: it comes with Show more', async () => {
    const rows = seedSessions(60).map((r) => (r.id === 's0035' ? open(r, { callCount: 0 }) : r));
    const m = mountMany(rows, withCounts(60, 0, [liveSession({ id: 's0035', tokenId: 't1' })]));
    await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(20));
    m.fake.rows = m.fake.rows.map((r) => (r.id === 's0035' ? endOf(r, { callCount: 5 }) : r));
    m.rerender(withCounts(60, 0, []));
    await waitFor(() => expect(m.fake.getSession).toHaveBeenCalledWith({ id: 's0035' }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(idsText()).not.toContain('s0035');
    expect(screen.getAllByTestId('agent-page-session')).toHaveLength(20);
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(idsText()).toContain('s0035'));
  });

  it('reads every session that left the live set when it changes twice before the head read answers', async () => {
    const rows = seedSessions(40).map((r) => (r.id === 's0025' || r.id === 's0026' ? open(r, { callCount: 0 }) : r));
    const state = (live: string[]) => withCounts(40, 0, live.map(liveOf(rows)));
    const m = mountMany(rows, state(['s0025', 's0026']));
    await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(20));
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(40));
    // The first change's head read is held; the second change supersedes it.
    m.fake.listSessions.mockImplementationOnce(() => new Promise<AgentSessionRow[]>(() => {}));
    m.fake.rows = m.fake.rows.map((r) => (r.id === 's0025' ? endOf(r, { callCount: 4 }) : r));
    m.rerender(state(['s0026']));
    await waitFor(() => expect(m.fake.listSessions).toHaveBeenCalledTimes(3));
    m.fake.rows = m.fake.rows.map((r) => (r.id === 's0026' ? endOf(r, { callCount: 6 }) : r));
    m.rerender(state([]));
    const rowOf = (id: string) => screen.getAllByTestId('agent-page-session').find((el) => el.textContent!.includes(id))!;
    await waitFor(() => expect(rowOf('s0026').textContent).toContain('the client closed it'));
    await waitFor(() => expect(rowOf('s0025').textContent).toContain('the client closed it'));
    expect(rowOf('s0025').textContent).toContain('4 calls');
    // Both are read: a later change reads only what left since.
    const reads = m.fake.getSession.mock.calls.length;
    const heads = m.fake.listSessions.mock.calls.length;
    m.rerender(state(['s0010']));
    await waitFor(() => expect(m.fake.listSessions.mock.calls.length).toBeGreaterThan(heads));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(m.fake.getSession.mock.calls).toHaveLength(reads);
  });

  it('reads again, at the next change, a session whose read by id failed', async () => {
    const rows = seedSessions(40).map((r) => (r.id === 's0025' ? open(r, { callCount: 0 }) : r));
    const state = (live: string[]) => withCounts(40, 0, live.map(liveOf(rows)));
    const m = mountMany(rows, state(['s0025']));
    await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(20));
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(40));
    m.fake.rows = m.fake.rows.map((r) => (r.id === 's0025' ? endOf(r, { callCount: 4 }) : r));
    m.fake.getSession.mockRejectedValueOnce(new Error('boom'));
    m.rerender(state([]));
    await waitFor(() => expect(m.fake.getSession).toHaveBeenCalledTimes(1));
    const rowOf = () => screen.getAllByTestId('agent-page-session').find((el) => el.textContent!.includes('s0025'))!;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(rowOf().textContent).not.toContain('the client closed it');
    // Another session starts: the next head read picks the failed one up again.
    m.rerender(state(['s0001']));
    await waitFor(() => expect(rowOf().textContent).toContain('the client closed it'));
    expect(m.fake.getSession).toHaveBeenCalledTimes(2);
  });

  it('keeps for the next read a session that ended while a head read for another query landed', async () => {
    const rows = seedSessions(60).map((r) => (r.id === 's0030' ? open(r) : r));
    const state = (live: string[]) => withCounts(60, 0, live.map((id) => liveSession({ id, tokenId: 't1' })));
    const m = mountMany(rows, state(['s0030']));
    await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(20));
    let release: (rows: AgentSessionRow[]) => void = () => {};
    m.fake.listSessions.mockImplementationOnce(() => new Promise<AgentSessionRow[]>((resolve) => (release = resolve)));
    m.rerender(state([]));
    await waitFor(() => expect(m.fake.listSessions).toHaveBeenCalledTimes(2));
    fireEvent.change(screen.getByLabelText('Sort by'), { target: { value: 'calls' } });
    await waitFor(() => expect(m.fake.queries.at(-1)).toMatchObject({ sort: 'calls' }));
    await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(20));
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(40));
    expect(idsText()).toContain('s0030');
    m.fake.rows = m.fake.rows.map((r) => (r.id === 's0030' ? endOf(r) : r));
    // The old query's head answers now: it is not applied, and what it was to read is not forgotten.
    await act(async () => release([]));
    m.rerender(state(['s0001']));
    const rowOf = () => screen.getAllByTestId('agent-page-session').find((el) => el.textContent!.includes('s0030'))!;
    await waitFor(() => expect(rowOf().textContent).toContain('the client closed it'));
  });

  it('puts a live session that climbs under Calls in its new place, and under Last call', async () => {
    const rows = seedSessions(3, (i) => ({ callCount: [5, 3, 1][i]!, lastCallAt: new Date(Date.UTC(2026, 10, 27, 10, 0) - i * 60_000).toISOString() })).map((r) =>
      r.id === 's0001' ? open(r) : r,
    );
    const live = (calls: number, lastCallAt: string) => withCounts(3, 0, [liveSession({ id: 's0001', tokenId: 't1', callCount: calls, lastCallAt })]);
    const m = mountMany(rows, live(3, rows[1]!.lastCallAt!));
    await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(3));
    fireEvent.change(screen.getByLabelText('Sort by'), { target: { value: 'calls' } });
    await waitFor(() => expect(m.fake.queries.at(-1)).toMatchObject({ sort: 'calls' }));
    await waitFor(() => expect(idsText()).toEqual(['s0000', 's0001', 's0002']));
    m.rerender(live(9, rows[1]!.lastCallAt!));
    await waitFor(() => expect(idsText()).toEqual(['s0001', 's0000', 's0002']));
    // Under Last call, a call just now puts it first.
    fireEvent.change(screen.getByLabelText('Sort by'), { target: { value: 'lastCall' } });
    await waitFor(() => expect(m.fake.queries.at(-1)).toMatchObject({ sort: 'lastCall' }));
    await waitFor(() => expect(idsText()).toEqual(['s0000', 's0001', 's0002']));
    m.rerender(live(10, new Date(Date.UTC(2026, 10, 27, 11, 0)).toISOString()));
    await waitFor(() => expect(idsText()).toEqual(['s0001', 's0000', 's0002']));
  });

  it('reads the head once, after the calls settle, when a live session that is not loaded climbs into the top', async () => {
    const rows = seedSessions(60).map((r) => (r.id === 's0010' || r.id === 's0030' ? open(r) : r));
    const live = (calls30: number, calls10 = 3) =>
      withCounts(60, 0, [liveSession({ id: 's0030', tokenId: 't1', callCount: calls30 }), liveSession({ id: 's0010', tokenId: 't1', callCount: calls10 })]);
    const m = mountMany(rows, live(3));
    fireEvent.change(screen.getByLabelText('Sort by'), { target: { value: 'calls' } });
    await waitFor(() => expect(m.fake.queries.at(-1)).toMatchObject({ sort: 'calls' }));
    // Equal counts: the ids decide, so the first page is s0059 to s0040 and neither live session is on it.
    await waitFor(() => expect(idsText()[0]).toBe('s0059'));
    await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(20));
    expect(idsText()).not.toContain('s0030');
    // A session that stays below the last row loaded needs no read.
    const reads = m.fake.queries.length;
    m.rerender(live(3, 3));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 600));
    });
    expect(m.fake.queries).toHaveLength(reads);
    // One that passes it is read once however many calls it makes meanwhile.
    for (const calls of [4, 5, 6]) {
      m.fake.rows = m.fake.rows.map((r) => (r.id === 's0030' ? { ...r, callCount: calls } : r));
      m.rerender(live(calls));
      await act(async () => {
        await new Promise((r) => setTimeout(r, 100));
      });
    }
    // Nothing is read while the calls keep coming within the window.
    expect(m.fake.queries).toHaveLength(reads);
    await waitFor(() => expect(idsText()[0]).toBe('s0030'));
    expect(m.fake.queries).toHaveLength(reads + 1);
    expect(m.fake.queries.at(-1)!.before).toBeUndefined();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 600));
    });
    expect(m.fake.queries).toHaveLength(reads + 1);
  });

  /** 60 sessions whose call counts fall from 100; the two live ones, s0050 and s0051, are not among the 40 loaded. */
  function mountClimb() {
    const rows = seedSessions(60, (i) => ({ callCount: 100 - i })).map((r) => (r.id === 's0050' || r.id === 's0051' ? open(r) : r));
    const startOf = (id: string) => rows.find((r) => r.id === id)!.startedAt;
    const live = (counts: Record<string, number>) =>
      withCounts(60, 0, Object.entries(counts).map(([id, callCount]) => liveSession({ id, tokenId: 't1', callCount, startedAt: startOf(id) })));
    const m = mountMany(rows, live({ s0050: 50, s0051: 49 }));
    const setCount = (id: string, callCount: number) => {
      m.fake.rows = m.fake.rows.map((r) => (r.id === id ? { ...r, callCount } : r));
    };
    return { ...m, live, setCount };
  }

  async function loadForty(sort: string) {
    fireEvent.change(screen.getByLabelText('Sort by'), { target: { value: sort } });
    await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(20));
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(40));
  }

  it('brings in a live session that climbed above the last loaded row but not into the first page', async () => {
    const m = mountClimb();
    await loadForty('calls');
    expect(idsText()).not.toContain('s0050');
    m.setCount('s0050', 70);
    m.rerender(m.live({ s0050: 70, s0051: 49 }));
    // 70 calls sorts after 30 rows with more: the middle of what is loaded, past the head's 20.
    await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(41));
    expect(idsText().indexOf('s0050')).toBe(30);
    expect(m.fake.getSession).toHaveBeenCalledWith({ id: 's0050' });
    // Loaded now: a later head read does not fetch it again, and Show more still goes on from the last page read.
    m.fake.rows = m.fake.rows.map((r) => (r.id === 's0051' ? endOf(r, { callCount: 1 }) : r));
    m.rerender(m.live({ s0050: 70 }));
    await waitFor(() => expect(m.fake.getSession).toHaveBeenCalledWith({ id: 's0051' }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(m.fake.getSession.mock.calls.filter(([a]) => a.id === 's0050')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(60));
    expect(new Set(idsText()).size).toBe(60);
  });

  it('reads a climbing session again at the next head read when fetching it failed', async () => {
    const m = mountClimb();
    await loadForty('calls');
    m.setCount('s0050', 70);
    m.fake.getSession.mockRejectedValueOnce(new Error('boom'));
    m.rerender(m.live({ s0050: 70, s0051: 49 }));
    await waitFor(() => expect(m.fake.getSession).toHaveBeenCalledTimes(1));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(idsText()).not.toContain('s0050');
    // Another session ends: the next head read fetches it again.
    m.fake.rows = m.fake.rows.map((r) => (r.id === 's0051' ? endOf(r, { callCount: 1 }) : r));
    m.rerender(m.live({ s0050: 70 }));
    await waitFor(() => expect(idsText().indexOf('s0050')).toBe(30));
  });

  it('does not put a climbing session below the last loaded row when its stored counts still sort there', async () => {
    const m = mountClimb();
    await loadForty('calls');
    // The live list says 70 calls; the stored row has not caught up and still says 50: it belongs to a later page.
    m.rerender(m.live({ s0050: 70, s0051: 49 }));
    await waitFor(() => expect(m.fake.getSession).toHaveBeenCalledWith({ id: 's0050' }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 100));
    });
    expect(idsText()).not.toContain('s0050');
    expect(screen.getAllByTestId('agent-page-session')).toHaveLength(40);
  });

  it('still reads the sessions that keep climbing when another one leaves the climbing set inside the window', async () => {
    const m = mountClimb();
    await loadForty('calls');
    m.setCount('s0050', 70);
    m.setCount('s0051', 71);
    m.rerender(m.live({ s0050: 70, s0051: 71 }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 100));
    });
    // s0050 ends inside the window: a,b becomes b.
    m.fake.rows = m.fake.rows.map((r) => (r.id === 's0050' ? endOf(r, { callCount: 1 }) : r));
    m.rerender(m.live({ s0051: 71 }));
    await waitFor(() => expect(idsText()).toContain('s0051'));
    expect(idsText().indexOf('s0051')).toBe(29);
  });

  it('reads no head for a live session while the first page of a new query is still out', async () => {
    const rows = seedSessions(60).map((r) => (r.id === 's0030' ? open(r) : r));
    const m = mountMany(rows, withCounts(60, 0, [liveSession({ id: 's0030', tokenId: 't1', callCount: 3, startedAt: rows[30]!.startedAt })]));
    await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(20));
    const reads = m.fake.queries.length;
    let answer: (r: AgentSessionRow[]) => void = () => {};
    m.fake.listSessions.mockImplementationOnce(() => new Promise<AgentSessionRow[]>((resolve) => (answer = resolve)));
    fireEvent.change(screen.getByLabelText('Sort by'), { target: { value: 'calls' } });
    await waitFor(() => expect(m.fake.listSessions).toHaveBeenCalledTimes(reads + 1));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 700));
    });
    expect(m.fake.listSessions).toHaveBeenCalledTimes(reads + 1);
    await act(async () => answer(seedSessions(20)));
    await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(20));
  });

  it('reads the head again when a live session gains a problem under Only with problems, and not otherwise', async () => {
    const rows = seedSessions(30).map((r) => (r.id === 's0005' ? open(r) : r));
    const gained = (failed: number) => withCounts(30, 0, [liveSession({ id: 's0005', tokenId: 't1', failedCount: failed })]);
    const m = mountMany(rows, gained(0));
    await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(20));
    // Without the filter a live problem changes nothing to read.
    const reads = m.fake.queries.length;
    m.rerender(gained(1));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(m.fake.queries).toHaveLength(reads);
    m.rerender(gained(0));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Only with problems' }));
    await waitFor(() => expect(m.fake.queries.at(-1)).toMatchObject({ hasProblems: true }));
    await waitFor(() => expect(screen.queryAllByTestId('agent-page-session')).toHaveLength(0));
    m.fake.rows = m.fake.rows.map((r) => (r.id === 's0005' ? { ...r, failedCount: 1 } : r));
    m.rerender(gained(1));
    await waitFor(() => expect(idsText()).toEqual(['s0005']));
  });

  it('says an older page could not be read and offers Retry for that page', async () => {
    const m = mountMany(seedSessions(60), withCounts(60, 0));
    await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(20));
    m.fake.listSessions.mockRejectedValueOnce(new Error('boom'));
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    expect(await screen.findByText('Could not load older sessions.')).toBeTruthy();
    expect(screen.getAllByTestId('agent-page-session')).toHaveLength(20);
    // Named for what it retries, with the visible word inside the name.
    const retry = screen.getByRole('button', { name: 'Retry loading older sessions' });
    expect(retry.textContent).toBe('Retry');
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    fireEvent.click(retry);
    await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(40));
    expect(screen.queryByText('Could not load older sessions.')).toBeNull();
    expect(screen.getByRole('button', { name: 'Show more' })).toBeTruthy();
  });

  it('enables Show more again after a query change while an older page was still being read', async () => {
    const m = mountMany(seedSessions(60), withCounts(60, 0));
    await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(20));
    m.fake.listSessions.mockImplementationOnce(() => new Promise<AgentSessionRow[]>(() => {}));
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    expect((screen.getByRole('button', { name: 'Show more' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Sort by'), { target: { value: 'calls' } });
    await waitFor(() => expect(m.fake.queries.at(-1)).toMatchObject({ sort: 'calls' }));
    await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(20));
    expect((screen.getByRole('button', { name: 'Show more' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('shows each row with its folder, client, start, calls in tints, and short id, all as text', async () => {
    const hostile = '~/<img src=x onerror=alert(1)>/shop-api';
    const { container } = render(<div />);
    container.remove();
    mountAgent([[row('0123456789abcdef', 10, { folder: hostile, refusedCount: 2, failedCount: 1, callCount: 5 })]]);
    const item = (await screen.findAllByTestId('agent-page-session'))[0]!;
    expect(within(item).getByTestId('agent-page-session-where').textContent).toBe('shop-api');
    expect(within(item).getByTestId('agent-page-session-where').title).toBe(hostile);
    expect(item.textContent).toContain('claude-code 2');
    expect(item.textContent).toMatch(/(today|yesterday|\w{3} \d+) \d\d:\d\d–\d\d:\d\d · ran 5 min · the client closed it/);
    expect(within(item).getByTestId('agent-page-session-id').textContent).toBe('01234567');
    const parts = [...within(item).getByTestId('agent-page-session-counts').children].map((c) => [c.textContent, (c as HTMLElement).dataset.tone]);
    expect(parts).toEqual([['5 calls', 'neutral'], ['2 refused', 'warn'], ['1 failed', 'error']]);
    expect(item.querySelector('img')).toBeNull();
  });

  it("says a failed read failed, never \"has not connected yet\", and Retry reads again", async () => {
    let fail = true;
    const listSessions = vi.fn(async () => {
      if (fail) throw new Error('boom');
      return [row('a', 10)];
    });
    installAtelierMock({ agentAccess: { listSessions } });
    render(<AgentPage page={{ kind: 'agent', tokenId: 't1' }} state={agentState({ tokens: [{ ...TOKEN, sessionCount: 1 }] })} onNavigate={() => {}} />);
    expect(await screen.findByText("Could not load this Agent's sessions.")).toBeTruthy();
    expect(screen.queryByText('This Agent has not connected yet.')).toBeNull();
    expect(screen.queryByText('Loading…')).toBeNull();
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(1));
    expect(screen.queryByText("Could not load this Agent's sessions.")).toBeNull();
  });

  it('says it has not connected yet only when the read succeeded and the Agent has no session', async () => {
    mountMany([], withCounts(0, 0));
    expect(await screen.findByText('This Agent has not connected yet.')).toBeTruthy();
  });

  it('says only empty sessions are left, instead of "not connected", when every session is hidden', async () => {
    mountMany(seedSessions(5, () => ({ callCount: 0 })), withCounts(5, 5));
    expect(await screen.findByText(/Every session of this Agent is empty/)).toBeTruthy();
    expect(screen.queryByText('This Agent has not connected yet.')).toBeNull();
  });

  describe('Clear ended sessions…', () => {
    const open = async () => {
      fireEvent.click(screen.getByRole('button', { name: 'More session actions' }));
      fireEvent.click(await screen.findByRole('menuitem', { name: 'Clear ended sessions…' }));
      return screen.findByRole('dialog', { name: 'Clear ended sessions' });
    };

    it.each([
      ['Empty sessions only', { scope: 'empty', tokenId: 't1' }],
      ['Ended more than 30 days ago', { scope: 'olderThan', days: 30, tokenId: 't1' }],
      ['All ended sessions', { scope: 'ended', tokenId: 't1' }],
    ])('sends %s to main for this Agent, with days only for the age', async (label, input) => {
      const clearSessions = vi.fn(async () => ({ sessions: 3, calls: 9 }));
      const m = mountMany(seedSessions(30), withCounts(30, 0), { agentAccess: { clearSessions } as never });
      await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(20));
      const dialog = await open();
      expect((within(dialog).getByRole('radio', { name: 'Empty sessions only' }) as HTMLInputElement).checked).toBe(true);
      fireEvent.click(within(dialog).getByRole('radio', { name: label }));
      const reads = m.fake.queries.length;
      fireEvent.click(within(dialog).getByRole('button', { name: 'Continue…' }));
      await waitFor(() => expect(clearSessions).toHaveBeenCalledWith(input));
      expect(await screen.findByText('Deleted 3 sessions')).toBeTruthy();
      // Re-read from the first page, and the dialog is gone.
      await waitFor(() => expect(m.fake.queries.length).toBeGreaterThan(reads));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    });

    it('does nothing after main\'s dialog is cancelled: no toast, no re-read, the rows stay', async () => {
      const clearSessions = vi.fn(async () => ({ cancelled: true as const }));
      const m = mountMany(seedSessions(30), withCounts(30, 0), { agentAccess: { clearSessions } as never });
      await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(20));
      const reads = m.fake.queries.length;
      fireEvent.click(within(await open()).getByRole('button', { name: 'Continue…' }));
      await waitFor(() => expect(clearSessions).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(screen.queryByText(/^Deleted/)).toBeNull();
      expect(m.fake.queries).toHaveLength(reads);
      expect(screen.getAllByTestId('agent-page-session')).toHaveLength(20);
    });

    it('says so when main fails, and keeps the rows', async () => {
      const clearSessions = vi.fn(async () => {
        throw new Error('nope');
      });
      mountMany(seedSessions(30), withCounts(30, 0), { agentAccess: { clearSessions } as never });
      await waitFor(() => expect(screen.getAllByTestId('agent-page-session')).toHaveLength(20));
      fireEvent.click(within(await open()).getByRole('button', { name: 'Continue…' }));
      expect(await screen.findByText(/Could not clear the sessions|nope/)).toBeTruthy();
      expect(screen.getAllByTestId('agent-page-session')).toHaveLength(20);
    });
  });
});

describe('All activity', () => {
  function mountActivity(page: Extract<AgentsPage, { kind: 'activity' }>) {
    const queries: AgentCallsQuery[] = [];
    installAtelierMock({ agentAccess: { listCalls: async (q) => (queries.push(q), []) } });
    const onNavigate = vi.fn<(p: AgentsPage) => void>();
    const view = render(
      <AllActivityPage
        page={page}
        state={agentState({ tokens: [token('t2', 'zed'), token('t1', 'alpha')] })}
        connections={[connectionFixture({ id: 'c-shop', name: 'Shop' })]}
        onNavigate={onNavigate}
        onOpenQuery={() => {}}
      />,
    );
    return { queries, onNavigate, view };
  }

  it('reads the Log with a preset Connection, database and collection, and lets the namespace go', async () => {
    const m = mountActivity({ kind: 'activity', connectionId: 'c-shop', database: 'shop', collection: 'orders' });
    await waitFor(() => expect(m.queries[0]).toEqual({ outcome: 'all', connectionId: 'c-shop', database: 'shop', collection: 'orders', limit: 50 }));
    expect(screen.getByTestId('activity-namespace').textContent).toContain('shop.orders');
    fireEvent.click(screen.getByRole('button', { name: 'Show every collection, not only shop.orders' }));
    expect(m.onNavigate).toHaveBeenCalledWith({ kind: 'activity', connectionId: 'c-shop', database: undefined, collection: undefined });
  });

  it('filters by Agent, Connection and outcome', async () => {
    const m = mountActivity({ kind: 'activity', database: 'shop', collection: 'orders' });
    const agent = screen.getByLabelText('Agent') as HTMLSelectElement;
    expect([...agent.options].map((o) => o.textContent)).toEqual(['Every Agent', 'alpha', 'zed']);
    fireEvent.change(agent, { target: { value: 't2' } });
    expect(m.onNavigate).toHaveBeenLastCalledWith(expect.objectContaining({ tokenId: 't2' }));
    fireEvent.change(screen.getByLabelText('Connection'), { target: { value: 'c-shop' } });
    expect(m.onNavigate).toHaveBeenLastCalledWith({ kind: 'activity', connectionId: 'c-shop', database: undefined, collection: undefined });
    fireEvent.click(screen.getByRole('radio', { name: 'Refused' }));
    expect(m.onNavigate).toHaveBeenLastCalledWith(expect.objectContaining({ outcome: 'refused' }));
    m.view.rerender(
      <AllActivityPage
        page={{ kind: 'activity', tokenId: 't2', outcome: 'refused' }}
        state={agentState({ tokens: [token('t2', 'zed')] })}
        connections={[]}
        onNavigate={() => {}}
        onOpenQuery={() => {}}
      />,
    );
    await waitFor(() => expect(m.queries.at(-1)).toEqual({ outcome: 'refused', tokenId: 't2', limit: 50 }));
  });

  it('offers the outcomes All, OK, Refused and Failed, and Failed reads the Read Log for failures', async () => {
    const m = mountActivity({ kind: 'activity' });
    const filter = screen.getByLabelText('Outcome');
    expect(within(filter).getAllByRole('radio').map((r) => (r as HTMLInputElement).value)).toEqual(['all', 'ok', 'refused', 'failed']);
    fireEvent.click(screen.getByRole('radio', { name: 'Failed' }));
    expect(m.onNavigate).toHaveBeenLastCalledWith(expect.objectContaining({ outcome: 'failed' }));
    m.view.rerender(
      <AllActivityPage page={{ kind: 'activity', outcome: 'failed' }} state={agentState()} connections={[]} onNavigate={() => {}} onOpenQuery={() => {}} />,
    );
    await waitFor(() => expect(m.queries.at(-1)).toEqual({ outcome: 'failed', limit: 50 }));
  });
});
