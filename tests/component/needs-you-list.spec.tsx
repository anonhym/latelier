// X30 §8 and X28 §6: Needs you lists Proposals next to Connection requests;
// Set-aside ones wait under a collapsed Not now; Decline asks the app confirm first.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '../helpers/render';
import { installAtelierMock, uninstallAtelierMock } from '../helpers/atelierMock';
import { backer, proposal } from '../helpers/agentProposalFixture';
import { NEEDS_YOU_EMPTY, NeedsYouList, type NeedsYouHandlers } from '../../src/features/agents/NeedsYouList';
import { laterItems, needsYouItems } from '../../src/features/agents/needsYou';
import { resetProposalStore } from '../../src/features/agents/proposalStore';
import type { AgentConnectionRequest, AgentProposal, AgentQueryRequest } from '@shared/types';
import { notify } from '../../src/theme/notifications';

afterEach(() => {
  uninstallAtelierMock();
  resetProposalStore();
  vi.restoreAllMocks();
});

const NOW = Date.parse('2026-11-27T10:30:00.000Z');

function mount(proposals: AgentProposal[], reviewing: string | null = null) {
  const decline = vi.fn(async () => ({ ok: true as const }));
  const reopen = vi.fn(async () => ({ ok: true as const }));
  installAtelierMock({
    agentProposals: {
      decline,
      reopen,
      list: async () => [],
      check: async () => ({ kind: 'not-open' as const, connectionName: 'Shop (prod)' }),
    },
  });
  const handlers: NeedsYouHandlers = { onOpenConnection: vi.fn(), onNotNow: vi.fn(async () => {}), onReview: vi.fn(), reviewsInPlace: (item) => item.proposal.id !== 'p-elsewhere', onOpenQuery: vi.fn() };
  render(
    <NeedsYouList
      items={needsYouItems(null, NOW, proposals, [])}
      later={laterItems(proposals, NOW, [])}
      handlers={handlers}
      reviewing={reviewing}
    />,
  );
  return { decline, reopen, handlers };
}

describe('Needs you', () => {
  it('says nothing needs you when the list is empty', () => {
    mount([]);
    expect(screen.getByTestId('needs-you').textContent).toContain(NEEDS_YOU_EMPTY);
    expect(screen.queryByTestId('needs-you-later-toggle')).toBeNull();
  });

  it('lists a pending Proposal with who proposes it and the pair', () => {
    mount([proposal({ backers: [backer(), backer({ tokenId: 't2', tokenName: 'ci' })] })]);
    const row = screen.getByTestId('needs-you-proposal');
    expect(row.textContent).toContain('laptop-claude and 1 other Agent propose');
    expect(row.textContent).toContain('orders.customerId');
    expect(row.textContent).toContain('customers._id');
  });

  it('Review hands the Proposal over, and opens the card under its row when reviewed here', () => {
    const p = proposal();
    const m = mount([p], 'p1');
    const row = screen.getByTestId('needs-you-proposal');
    const review = within(row).getByRole('button', { name: 'Review' });
    expect(review.getAttribute('aria-expanded')).toBe('true');
    expect(within(row).getByTestId('proposal-card')).toBeTruthy();
    fireEvent.click(review);
    expect(m.handlers.onReview).toHaveBeenCalledWith(expect.objectContaining({ kind: 'proposal', key: 'proposal:p1' }));
  });

  it('makes Review a disclosure only where it opens the Proposal in place', () => {
    mount([proposal({ id: 'p-here' }), proposal({ id: 'p-elsewhere', createdAt: '2026-11-27T09:00:00.000Z' })]);
    const [here, elsewhere] = screen.getAllByTestId('needs-you-proposal');
    expect(here!.dataset.proposalId).toBe('p-here');
    expect(within(here!).getByRole('button', { name: 'Review' }).getAttribute('aria-expanded')).toBe('false');
    expect(within(elsewhere!).getByRole('button', { name: 'Review' }).hasAttribute('aria-expanded')).toBe(false);
  });

  it('keeps set-aside Proposals under a collapsed Not now, apart from the count', () => {
    mount([proposal({ id: 'p-later', status: 'later' })]);
    expect(screen.getByTestId('needs-you').textContent).toContain(NEEDS_YOU_EMPTY);
    const toggle = screen.getByTestId('needs-you-later-toggle');
    expect(toggle.textContent).toBe('Not now (1)');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('needs-you-later-proposal')).toBeNull();
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByTestId('needs-you-later-proposal')).toBeTruthy();
  });

  it('opens Not now by itself when the Proposal under review waits there', () => {
    mount([proposal({ id: 'p-later', status: 'later' })], 'p-later');
    expect(screen.getByTestId('needs-you-later-toggle').getAttribute('aria-expanded')).toBe('true');
    expect(within(screen.getByTestId('needs-you-later-proposal')).getByTestId('proposal-card')).toBeTruthy();
  });

  it('names its target on every repeated button, so a screen reader can tell the rows apart', () => {
    mount([proposal({ id: 'p1' }), proposal({ id: 'p-later', status: 'later' })]);
    fireEvent.click(screen.getByTestId('needs-you-later-toggle'));
    const pair = 'orders.customerId → customers._id';
    expect(within(screen.getByTestId('needs-you-proposal')).getByRole('button', { name: `Decline: laptop-claude ${pair}` })).toBeTruthy();
    expect(within(screen.getByTestId('needs-you-later-proposal')).getByRole('button', { name: `Move back: laptop-claude ${pair}` })).toBeTruthy();
  });

  it('Move back returns a set-aside Proposal to the list', async () => {
    const m = mount([proposal({ id: 'p-later', status: 'later' })]);
    fireEvent.click(screen.getByTestId('needs-you-later-toggle'));
    fireEvent.click(within(screen.getByTestId('needs-you-later-proposal')).getByRole('button', { name: /^Move back: / }));
    await waitFor(() => expect(m.reopen).toHaveBeenCalledWith({ id: 'p-later' }));
  });

  it('Decline asks the app confirm first, and Cancel declines nothing', async () => {
    const m = mount([proposal()]);
    fireEvent.click(within(screen.getByTestId('needs-you-proposal')).getByRole('button', { name: /^Decline: / }));
    const dialog = await screen.findByRole('dialog', { name: 'Decline this Proposal?' });
    expect(dialog.textContent).toContain('will not be suggested again, by reference discovery or by any Agent');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(m.decline).not.toHaveBeenCalled();

    fireEvent.click(within(screen.getByTestId('needs-you-proposal')).getByRole('button', { name: /^Decline: / }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Decline this Proposal?' })).getByRole('button', { name: 'Decline' }));
    await waitFor(() => expect(m.decline).toHaveBeenCalledWith({ id: 'p1' }));
  });
});

// X30 §19.7: requests for one Connection are one item.
describe('Needs you, grouped by Connection', () => {
  const minutesAgo = (m: number) => new Date(NOW - m * 60_000).toISOString();
  const asked = (sessionId: string, over: Partial<AgentConnectionRequest> = {}): AgentConnectionRequest => ({
    sessionId,
    tokenName: `agent-${sessionId}`,
    clientName: 'claude-code',
    folder: `~/Projects/${sessionId}`,
    connectionId: 'c-shop',
    connectionName: 'Shop (prod)',
    firstAt: minutesAgo(3),
    lastAt: minutesAgo(2),
    count: 1,
    lastTool: 'find',
    database: 'shop',
    collection: 'orders',
    lastOutcome: 'refused',
    ...over,
  });

  function mountRequests(requests: AgentConnectionRequest[], proposals: AgentProposal[] = []) {
    installAtelierMock({ agentProposals: { list: async () => [] } });
    const handlers: NeedsYouHandlers = { onOpenConnection: vi.fn(), onNotNow: vi.fn(async () => {}), onReview: vi.fn(), reviewsInPlace: () => true, onOpenQuery: vi.fn() };
    render(
      <NeedsYouList
        items={needsYouItems({ connectionRequests: requests }, NOW, proposals, [])}
        later={[]}
        handlers={handlers}
      />,
    );
    return handlers;
  }

  const three = [asked('s1', { lastAt: minutesAgo(8) }), asked('s2', { lastAt: minutesAgo(1), lastTool: 'count' }), asked('s3', { lastAt: minutesAgo(4) })];

  it('says how many sessions asked, lists each with its own meta, newest first', () => {
    mountRequests(three);
    const group = screen.getByTestId('needs-you-request-group');
    expect(within(group).getByText(/sessions asked for/).textContent).toBe('3 sessions asked for Shop (prod)');
    const sessions = within(group).getAllByTestId('needs-you-group-session');
    expect(sessions.map((s) => s.textContent)).toEqual([
      'agent-s2 · claude-code · ~/Projects/s2 · 1m ago · count on shop.orderss2Not now',
      'agent-s3 · claude-code · ~/Projects/s3 · 4m ago · find on shop.orderss3Not now',
      'agent-s1 · claude-code · ~/Projects/s1 · 8m ago · find on shop.orderss1Not now',
    ]);
    // One item in the badge, not three.
    expect(screen.getByTestId('needs-you').querySelector('h2')?.textContent).toContain('1');
    expect(screen.queryByTestId('needs-you-request')).toBeNull();
  });

  it('offers Open once for the group', () => {
    const h = mountRequests(three);
    const buttons = screen.getAllByRole('button', { name: 'Open Shop (prod)' });
    expect(buttons).toHaveLength(1);
    fireEvent.click(buttons[0]!);
    expect(h.onOpenConnection).toHaveBeenCalledTimes(1);
    expect(h.onOpenConnection).toHaveBeenCalledWith('c-shop');
  });

  it('names its target on a single request\'s Not now and on Not now for all', () => {
    mountRequests([asked('s1')]);
    expect(within(screen.getByTestId('needs-you-request')).getByRole('button', { name: 'Not now: agent-s1 · claude-code · ~/Projects/s1 · 2m ago · find on shop.orders · s1' })).toBeTruthy();
    cleanup();
    mountRequests(three);
    expect(within(screen.getByTestId('needs-you-request-group')).getByRole('button', { name: 'Not now for all: Shop (prod)' })).toBeTruthy();
  });

  it('Not now for all hands every request of the group over together, and no other Connection\'s', () => {
    const h = mountRequests([...three, asked('other', { connectionId: 'c-logs', connectionName: 'Logs' })]);
    fireEvent.click(within(screen.getByTestId('needs-you-request-group')).getByRole('button', { name: /^Not now for all: / }));
    expect(h.onNotNow).toHaveBeenCalledTimes(1);
    const items = (h.onNotNow as ReturnType<typeof vi.fn>).mock.calls[0]![0] as Array<{ sessionId: string; connectionId: string }>;
    expect(items.map((r) => r.sessionId).sort((a, b) => (a < b ? -1 : 1))).toEqual(['s1', 's2', 's3']);
    expect(items.every((r) => r.connectionId === 'c-shop')).toBe(true);
  });

  it('gives each listed session its own Not now, which dismisses only that one', () => {
    const h = mountRequests(three);
    fireEvent.click(screen.getByRole('button', { name: /^Not now: agent-s3 · .* · s3$/ }));
    expect(h.onNotNow).toHaveBeenCalledTimes(1);
    expect(h.onNotNow).toHaveBeenCalledWith([expect.objectContaining({ sessionId: 's3', connectionId: 'c-shop' })]);
  });

  it('names the Not now of two like sessions of one Agent apart, and draws what tells them apart', () => {
    mountRequests([
      asked('0123456789ab', { tokenName: 'laptop-claude', folder: '~/Projects/shop', lastAt: minutesAgo(1) }),
      asked('fedcba987654', { tokenName: 'laptop-claude', folder: '~/Projects/shop', lastAt: minutesAgo(1) }),
    ]);
    const names = screen.getAllByRole('button', { name: /^Not now: / }).map((b) => b.getAttribute('aria-label'));
    expect(new Set(names).size).toBe(2);
    expect(names.map((n) => n!.endsWith('01234567') || n!.endsWith('fedcba98'))).toEqual([true, true]);
    expect(screen.getAllByTestId('needs-you-group-session-id').map((e) => e.textContent).sort((a, b) => (a! < b! ? -1 : 1))).toEqual(['01234567', 'fedcba98']);
  });

  it('keeps every Not now of the group off while a dismissal runs, and on again once it settled', async () => {
    const h = mountRequests(three);
    let settle: () => void = () => {};
    vi.mocked(h.onNotNow).mockImplementationOnce(() => new Promise<void>((resolve) => (settle = resolve)));
    const all = screen.getByRole('button', { name: /^Not now for all: / }) as HTMLButtonElement;
    fireEvent.click(all);
    await waitFor(() => expect(all.disabled).toBe(true));
    expect((screen.getAllByRole('button', { name: /^Not now: / }) as HTMLButtonElement[]).every((b) => b.disabled)).toBe(true);
    fireEvent.click(all);
    expect(h.onNotNow).toHaveBeenCalledTimes(1);
    await act(async () => settle());
    expect(all.disabled).toBe(false);
  });

  it('draws a group of one exactly as a single request, with no group controls', () => {
    const h = mountRequests([asked('s1')]);
    const row = screen.getByTestId('needs-you-request');
    expect(row.textContent).toContain('agent-s1 asked for Shop (prod). It is shared, but not open, so the call was refused.');
    expect(screen.queryByTestId('needs-you-request-group')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Not now for all: / })).toBeNull();
    fireEvent.click(within(row).getByRole('button', { name: /^Not now: / }));
    expect(h.onNotNow).toHaveBeenCalledTimes(1);
    expect(h.onNotNow).toHaveBeenCalledWith([expect.objectContaining({ sessionId: 's1' })]);
  });

  it('keeps a single request\'s Not now off while its dismissal runs, and on again once it settled', async () => {
    const h = mountRequests([asked('s1')]);
    let settle: () => void = () => {};
    vi.mocked(h.onNotNow).mockImplementationOnce(() => new Promise<void>((resolve) => (settle = resolve)));
    const notNow = within(screen.getByTestId('needs-you-request')).getByRole('button', { name: /^Not now: / }) as HTMLButtonElement;
    fireEvent.click(notNow);
    await waitFor(() => expect(notNow.disabled).toBe(true));
    fireEvent.click(notNow);
    expect(h.onNotNow).toHaveBeenCalledTimes(1);
    await act(async () => settle());
    expect(notNow.disabled).toBe(false);
  });

  it('keeps separate Connections apart, each its own item', () => {
    mountRequests([asked('s1'), asked('s2'), asked('s3', { connectionId: 'c-logs', connectionName: 'Logs' })]);
    expect(screen.getAllByTestId('needs-you-request-group')).toHaveLength(1);
    expect(screen.getAllByTestId('needs-you-request')).toHaveLength(1);
    expect(screen.getByTestId('needs-you').querySelector('h2')?.textContent).toContain('2');
  });
});

describe('Needs you: a Query request (X30 §20.2)', () => {
  const query = (over: Partial<AgentQueryRequest> = {}): AgentQueryRequest => ({
    id: 'q1',
    sessionId: 's1',
    tokenName: 'laptop-claude',
    clientName: 'claude-code',
    folder: null,
    connectionId: 'c-shop',
    connectionName: 'Shop (prod)',
    database: 'shop',
    collection: 'orders',
    kind: 'find',
    reason: 'Orders still open\n<b>not markup</b>',
    createdAt: '2026-11-27T10:28:00.000Z',
    ...over,
  });

  function mountQuery(request: AgentQueryRequest, agentAccess: Record<string, unknown> = {}) {
    const openQueryRequest = vi.fn(async () => ({ kind: 'find' as const, connectionId: 'c-shop', database: 'shop', collection: 'orders', request: '{"filter":{"status":"open"},"limit":20}' }));
    const declineQueryRequest = vi.fn(async () => ({ ok: true as const }));
    installAtelierMock({ agentProposals: { list: async () => [] }, agentAccess: { openQueryRequest, declineQueryRequest, ...agentAccess } });
    const handlers: NeedsYouHandlers = { onOpenConnection: vi.fn(), onNotNow: vi.fn(async () => {}), onReview: vi.fn(), reviewsInPlace: () => true, onOpenQuery: vi.fn() };
    render(<NeedsYouList items={needsYouItems({ connectionRequests: [], queryRequests: [request] }, NOW, [], [])} later={[]} handlers={handlers} reviewing={null} />);
    return { handlers, openQueryRequest, declineQueryRequest };
  }

  it('says who wants to show what on which collection, with the reason quoted as plain text', () => {
    mountQuery(query());
    const row = screen.getByTestId('needs-you-query');
    expect(row.textContent).toContain('laptop-claude wants to show you a find on shop.orders');
    const reason = within(row).getByTestId('query-request-reason');
    expect(reason.textContent).toContain("In laptop-claude's words");
    const quote = reason.querySelector('blockquote')!;
    expect(quote.textContent).toBe('Orders still open\n<b>not markup</b>');
    expect(quote.querySelector('b')).toBeNull();
    expect(quote.style.fontStyle).toBe('italic');
    // Open and Decline only: the request already waits here, so there is no Not now.
    expect(within(row).getAllByRole('button').map((b) => b.textContent)).toEqual(['Open', 'Decline']);
  });

  it('names an aggregation, and shows no reason box when the Agent gave none', () => {
    mountQuery(query({ kind: 'aggregate', reason: null }));
    const row = screen.getByTestId('needs-you-query');
    expect(row.textContent).toContain('wants to show you an aggregation on shop.orders');
    expect(within(row).queryByTestId('query-request-reason')).toBeNull();
  });

  it('Open asks main for the query and fills a tab with it, never run', async () => {
    const m = mountQuery(query());
    fireEvent.click(screen.getByRole('button', { name: 'Open: laptop-claude a find on shop.orders' }));
    await waitFor(() => expect(m.handlers.onOpenQuery).toHaveBeenCalledTimes(1));
    expect(m.openQueryRequest).toHaveBeenCalledWith({ id: 'q1' });
    expect(m.handlers.onOpenQuery).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'find', connectionId: 'c-shop', database: 'shop', collection: 'orders', queryRaw: '{"status":"open"}', limit: '20' }),
    );
  });

  it('says the query is no longer waiting when main has dropped it, and opens nothing', async () => {
    const error = vi.spyOn(notify, 'error').mockImplementation(() => undefined as never);
    const m = mountQuery(query(), {
      openQueryRequest: vi.fn(async () => {
        throw { code: 'NOT_FOUND', message: 'This query is no longer waiting.' };
      }),
    });
    fireEvent.click(screen.getByRole('button', { name: 'Open: laptop-claude a find on shop.orders' }));
    await waitFor(() => expect(error).toHaveBeenCalledWith('This query is no longer waiting.'));
    expect(m.handlers.onOpenQuery).not.toHaveBeenCalled();
  });

  it('Decline refuses it in main, with no confirm, and opens nothing', async () => {
    const m = mountQuery(query());
    fireEvent.click(screen.getByRole('button', { name: 'Decline: laptop-claude a find on shop.orders' }));
    await waitFor(() => expect(m.declineQueryRequest).toHaveBeenCalledWith({ id: 'q1' }));
    expect(m.handlers.onOpenQuery).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
