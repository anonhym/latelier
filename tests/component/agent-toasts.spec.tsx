// X30 §8 and §10.1: Agent toasts in Databases mode — one per new Needs you
// item, never taking the focus, folding from the fourth request, and none in
// Agents mode.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '../helpers/render';
import { installAtelierMock, uninstallAtelierMock } from '../helpers/atelierMock';
import { agentState } from '../helpers/agentsWorkspace';
import { proposal } from '../helpers/agentProposalFixture';
import { AgentToastStack, type AgentToastHandlers } from '../../src/features/agents/AgentToastStack';
import { notify } from '../../src/theme/notifications';
import type { AgentAccessState, AgentConnectionRequest, AgentProposal, AgentQueryRequest } from '@shared/types';

afterEach(() => {
  uninstallAtelierMock();
  vi.restoreAllMocks();
});

const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();

const request = (over: Partial<AgentConnectionRequest> = {}): AgentConnectionRequest => ({
  sessionId: 's1',
  tokenName: 'laptop-claude',
  clientName: 'claude-code',
  folder: '~/Projects/shop-api',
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

interface Props {
  state: AgentAccessState;
  proposals?: AgentProposal[];
  proposalsLoaded?: boolean;
  needsYouVisible?: boolean;
}

function mount(initial: Props, opts: { later?: () => Promise<{ ok: true }>; agentAccess?: NonNullable<Parameters<typeof installAtelierMock>[0]>['agentAccess'] } = {}) {
  const later = vi.fn(opts.later ?? (async () => ({ ok: true as const })));
  installAtelierMock({ agentProposals: { later, list: async () => [] }, ...(opts.agentAccess ? { agentAccess: opts.agentAccess } : {}) });
  const handlers: AgentToastHandlers = {
    onOpenConnection: vi.fn(),
    onViewSession: vi.fn(),
    onReview: vi.fn(),
    onOpenAgents: vi.fn(),
    onOpenQuery: vi.fn(),
  };
  const ui = (p: Props) => (
    <div>
      <button type="button">Run</button>
      <AgentToastStack
        state={p.state}
        proposals={p.proposals ?? []}
        proposalsLoaded={p.proposalsLoaded ?? true}
        needsYouVisible={p.needsYouVisible ?? false}
        handlers={handlers}
      />
    </div>
  );
  const view = render(ui(initial));
  return { handlers, later, update: (p: Props) => view.rerender(ui(p)) };
}

const requestCards = () => screen.queryAllByTestId('agent-toast-request');

describe('Agent toasts', () => {
  it('shows a request in a labelled region, and never takes the focus', () => {
    const m = mount({ state: agentState() });
    const run = screen.getByRole('button', { name: 'Run' });
    run.focus();
    m.update({ state: agentState({ connectionRequests: [request()] }) });
    const region = screen.getByRole('region', { name: 'Agent requests' });
    const card = within(region).getByTestId('agent-toast-request');
    expect(card.dataset.testid).toBe('agent-toast-request');
    expect(card.textContent).toContain('laptop-claude');
    expect(card.textContent).toContain('Shop (prod)');
    expect(document.activeElement).toBe(run);
  });

  it('opens the Connection through the ordinary connect action, and the toast goes', () => {
    const m = mount({ state: agentState({ connectionRequests: [request()] }) });
    fireEvent.click(screen.getByRole('button', { name: 'Open Shop (prod)' }));
    expect(m.handlers.onOpenConnection).toHaveBeenCalledWith('c-shop');
    expect(requestCards()).toHaveLength(0);
  });

  it('views the session', () => {
    const m = mount({ state: agentState({ connectionRequests: [request()] }) });
    fireEvent.click(screen.getByRole('button', { name: 'View session' }));
    expect(m.handlers.onViewSession).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 's1', connectionId: 'c-shop' }));
    expect(requestCards()).toHaveLength(0);
  });

  it('dismissing hides the toast only: it does not come back while the request stays open', () => {
    const state = agentState({ connectionRequests: [request()] });
    const m = mount({ state });
    fireEvent.click(within(requestCards()[0]!).getByRole('button', { name: 'Dismiss request for Shop (prod)' }));
    expect(requestCards()).toHaveLength(0);
    m.update({ state: agentState({ connectionRequests: [request({ count: 2, lastAt: minutesAgo(1) })] }) });
    expect(requestCards()).toHaveLength(0);
  });

  it('toasts a request again once it has left and come back', () => {
    const m = mount({ state: agentState({ connectionRequests: [request()] }) });
    fireEvent.click(within(requestCards()[0]!).getByRole('button', { name: 'Dismiss request for Shop (prod)' }));
    m.update({ state: agentState({ connectionRequests: [] }) });
    m.update({ state: agentState({ connectionRequests: [request()] }) });
    expect(requestCards()).toHaveLength(1);
  });

  it('folds requests into one card from the fourth', () => {
    const three = ['a', 'b', 'c'].map((id, i) => request({ connectionId: id, connectionName: id, lastAt: minutesAgo(10 - i) }));
    const m = mount({ state: agentState({ connectionRequests: three }) });
    expect(requestCards()).toHaveLength(3);
    m.update({ state: agentState({ connectionRequests: [...three, request({ connectionId: 'd', connectionName: 'd', lastAt: minutesAgo(1) })] }) });
    expect(requestCards()).toHaveLength(0);
    const fold = screen.getByTestId('agent-toast-fold');
    expect(fold.textContent).toContain('4 Agent requests');
    fireEvent.click(within(fold).getByRole('button', { name: 'Open Agents' }));
    expect(m.handlers.onOpenAgents).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('agent-toast-fold')).toBeNull();
  });

  it('shows nothing while the Needs you list is on screen, and an item seen there does not toast later', () => {
    const m = mount({ state: agentState({ connectionRequests: [request()] }), needsYouVisible: true });
    expect(screen.getByRole('region', { name: 'Agent requests' }).children).toHaveLength(0);
    m.update({ state: agentState({ connectionRequests: [request()] }), needsYouVisible: false });
    expect(requestCards()).toHaveLength(0);
  });

  it('hides a toast already showing once the Needs you list is on screen', () => {
    const state = agentState({ connectionRequests: [request()] });
    const m = mount({ state });
    expect(requestCards()).toHaveLength(1);
    m.update({ state, needsYouVisible: true });
    expect(screen.getByRole('region', { name: 'Agent requests' }).children).toHaveLength(0);
  });

  it('does not toast the Proposals already open at launch, only new ones', () => {
    const old = proposal({ id: 'p-old' });
    const m = mount({ state: agentState(), proposals: [], proposalsLoaded: false });
    m.update({ state: agentState(), proposals: [old], proposalsLoaded: true });
    expect(screen.queryAllByTestId('agent-toast-proposal')).toHaveLength(0);
    m.update({ state: agentState(), proposals: [old, proposal({ id: 'p-new', createdAt: minutesAgo(1) })], proposalsLoaded: true });
    const cards = screen.getAllByTestId('agent-toast-proposal');
    expect(cards).toHaveLength(1);
    expect(cards[0]!.textContent).toContain('proposes');
  });

  it('is one polite live region that exists before any toast, so a new toast is announced', () => {
    const m = mount({ state: agentState() });
    const region = screen.getByRole('region', { name: 'Agent requests' });
    expect(region.getAttribute('aria-live')).toBe('polite');
    expect(region.getAttribute('aria-relevant')).toBe('additions');
    expect(region.children).toHaveLength(0);
    m.update({ state: agentState({ connectionRequests: [request()] }) });
    // The same node gained the toast, so it is the addition the region announces; no card nests a second region.
    expect(screen.getByRole('region', { name: 'Agent requests' })).toBe(region);
    expect(region.textContent).toContain('Shop (prod)');
    expect(region.querySelector('[role="status"], [aria-live]')).toBeNull();
  });

  it('names what each close button closes', () => {
    const m = mount({ state: agentState({ connectionRequests: [request()] }), proposals: [], proposalsLoaded: true });
    m.update({ state: agentState({ connectionRequests: [request()] }), proposals: [proposal({ id: 'p-new' })], proposalsLoaded: true });
    expect(screen.getByRole('button', { name: 'Dismiss request for Shop (prod)' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Dismiss Proposal from laptop-claude' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull();
  });

  it('names the folded request card close button with its count', () => {
    const four = ['a', 'b', 'c', 'd'].map((id, i) => request({ connectionId: id, connectionName: id, lastAt: minutesAgo(10 - i) }));
    mount({ state: agentState({ connectionRequests: four }) });
    expect(screen.getByRole('button', { name: 'Dismiss 4 Agent requests' })).toBeTruthy();
  });

  it('folds Proposal toasts from the fourth into "N Proposals from {Agent}", and Open shows them in Needs you', () => {
    const m = mount({ state: agentState(), proposals: [], proposalsLoaded: true });
    const props = (n: number) => Array.from({ length: n }, (_, i) => proposal({ id: `p${i}`, createdAt: minutesAgo(10 - i) }));
    m.update({ state: agentState(), proposals: props(3), proposalsLoaded: true });
    expect(screen.getAllByTestId('agent-toast-proposal')).toHaveLength(3);
    m.update({ state: agentState(), proposals: props(4), proposalsLoaded: true });
    expect(screen.queryAllByTestId('agent-toast-proposal')).toHaveLength(0);
    const fold = screen.getByTestId('agent-toast-proposal-fold');
    expect(fold.textContent).toContain('4 Proposals from laptop-claude');
    expect(screen.getByRole('button', { name: 'Dismiss 4 Proposals from laptop-claude' })).toBeTruthy();
    fireEvent.click(within(fold).getByRole('button', { name: 'Open' }));
    expect(m.handlers.onOpenAgents).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('agent-toast-proposal-fold')).toBeNull();
  });

  it('Review hands the Proposal over, and the toast goes', async () => {
    const m = mount({ state: agentState(), proposals: [], proposalsLoaded: true });
    m.update({ state: agentState(), proposals: [proposal({ id: 'p-new' })], proposalsLoaded: true });
    fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    expect(m.handlers.onReview).toHaveBeenCalledWith(expect.objectContaining({ kind: 'proposal', key: 'proposal:p-new' }));
    expect(screen.queryAllByTestId('agent-toast-proposal')).toHaveLength(0);
    await act(async () => {});
  });

  it('Not now hides the toast at once, and says so when putting the Proposal off fails', async () => {
    const error = vi.spyOn(notify, 'error').mockImplementation(() => undefined as never);
    let fail!: (e: Error) => void;
    const m = mount({ state: agentState(), proposals: [], proposalsLoaded: true }, { later: () => new Promise((_, reject) => (fail = reject)) });
    m.update({ state: agentState(), proposals: [proposal({ id: 'p-new' })], proposalsLoaded: true });
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    // Gone before main answers.
    expect(screen.queryAllByTestId('agent-toast-proposal')).toHaveLength(0);
    expect(m.later).toHaveBeenCalledWith({ id: 'p-new' });
    await act(async () => fail(new Error('the Proposal was decided elsewhere')));
    await waitFor(() => expect(error).toHaveBeenCalledWith(expect.stringContaining('decided elsewhere')));
  });
});

describe('Agent toasts: Query requests (X30 §20.3)', () => {
  const query = (id: string, over: Partial<AgentQueryRequest> = {}): AgentQueryRequest => ({
    id,
    sessionId: 's1',
    tokenName: 'laptop-claude',
    clientName: 'claude-code',
    folder: null,
    connectionId: 'c-shop',
    connectionName: 'Shop (prod)',
    database: 'shop',
    collection: 'orders',
    kind: 'find',
    reason: 'Orders still open',
    createdAt: minutesAgo(1),
    ...over,
  });
  const queryCards = () => screen.queryAllByTestId('agent-toast-query');

  function mountQueries(queries: AgentQueryRequest[]) {
    const openQueryRequest = vi.fn(async () => ({ kind: 'find' as const, connectionId: 'c-shop', database: 'shop', collection: 'orders', request: '{"filter":{"a":1}}' }));
    const declineQueryRequest = vi.fn(async () => ({ ok: true as const }));
    const m = mount({ state: agentState() }, { agentAccess: { openQueryRequest, declineQueryRequest } });
    m.update({ state: agentState({ queryRequests: queries }) });
    return { ...m, openQueryRequest, declineQueryRequest };
  }

  it('toasts a Query request with its sentence and the reason, and Open fills a tab', async () => {
    const m = mountQueries([query('q1')]);
    const [card] = queryCards();
    expect(card!.textContent).toContain('laptop-claude wants to show you a find on shop.orders');
    expect(card!.textContent).toContain('Orders still open');
    fireEvent.click(within(card!).getByRole('button', { name: 'Open: laptop-claude a find on shop.orders' }));
    expect(queryCards()).toHaveLength(0);
    await waitFor(() => expect(m.handlers.onOpenQuery).toHaveBeenCalledWith(expect.objectContaining({ kind: 'find', queryRaw: '{"a":1}' })));
    expect(m.openQueryRequest).toHaveBeenNthCalledWith(1, { id: 'q1', keep: true });
    await waitFor(() => expect(m.openQueryRequest).toHaveBeenNthCalledWith(2, { id: 'q1' }));
  });

  it('leaves the request in main when the tab could not be filled', async () => {
    const m = mountQueries([query('q1')]);
    m.handlers.onOpenQuery = vi.fn(async () => false);
    m.update({ state: agentState({ queryRequests: [query('q1')] }) });
    fireEvent.click(within(queryCards()[0]!).getByRole('button', { name: /^Open: / }));
    await waitFor(() => expect(m.handlers.onOpenQuery).toHaveBeenCalled());
    await act(async () => new Promise((r) => setTimeout(r, 20)));
    expect(m.openQueryRequest.mock.calls).toEqual([[{ id: 'q1', keep: true }]]);
  });

  it('names Open and Decline for the request, as the Needs you rows do', () => {
    mountQueries([query('q1')]);
    const card = queryCards()[0]!;
    expect(within(card).getByRole('button', { name: 'Open: laptop-claude a find on shop.orders' })).toBeTruthy();
    expect(within(card).getByRole('button', { name: 'Decline: laptop-claude a find on shop.orders' })).toBeTruthy();
  });

  it('clamps a long reason to a few lines in the toast only', () => {
    const reason = Array.from({ length: 500 }, (_, i) => `line ${i}`).join('\n');
    mountQueries([query('q1', { reason })]);
    const quote = within(queryCards()[0]!).getByText(/line 0/);
    expect(quote.style.overflow).toBe('hidden');
    expect(quote.style.getPropertyValue('-webkit-line-clamp')).toBe('3');
    // The text itself is whole: Needs you shows it all.
    expect(quote.textContent).toBe(reason);
  });

  it('Not now hides the toast only: the request stays in main', () => {
    const m = mountQueries([query('q1')]);
    fireEvent.click(within(queryCards()[0]!).getByRole('button', { name: 'Not now' }));
    expect(queryCards()).toHaveLength(0);
    expect(m.declineQueryRequest).not.toHaveBeenCalled();
    expect(m.openQueryRequest).not.toHaveBeenCalled();
  });

  it('Decline hides the toast and refuses the request', async () => {
    const m = mountQueries([query('q1')]);
    fireEvent.click(within(queryCards()[0]!).getByRole('button', { name: /^Decline: / }));
    expect(queryCards()).toHaveLength(0);
    await waitFor(() => expect(m.declineQueryRequest).toHaveBeenCalledWith({ id: 'q1' }));
  });

  it('dismisses with a ✕ named for the Agent, which declines nothing', () => {
    const m = mountQueries([query('q1')]);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss query from laptop-claude' }));
    expect(queryCards()).toHaveLength(0);
    expect(m.declineQueryRequest).not.toHaveBeenCalled();
  });

  it('folds four into one card that opens the Agents page', () => {
    const m = mountQueries(['q1', 'q2', 'q3', 'q4'].map((id) => query(id)));
    expect(queryCards()).toHaveLength(0);
    const fold = screen.getByTestId('agent-toast-query-fold');
    expect(fold.textContent).toContain('4 queries from laptop-claude');
    fireEvent.click(within(fold).getByRole('button', { name: 'Open' }));
    expect(m.handlers.onOpenAgents).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('agent-toast-query-fold')).toBeNull();
  });
});
