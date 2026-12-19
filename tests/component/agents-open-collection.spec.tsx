// X30 §5.2 and §8: Open collection on any call that names one, and the
// Proposal card's two collection links. Each acts only on an open Connection.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '../helpers/render';
import { collectionTabFixture, connectionFixture, installAtelierMock, uninstallAtelierMock } from '../helpers/atelierMock';
import { agentState, liveSession, mountAgentsWorkspace, token } from '../helpers/agentsWorkspace';
import { callRow, proposal } from '../helpers/agentProposalFixture';
import { requestAgentsPage } from '../../src/features/agents/agentsNav';
import { CollectionLinksContext, type CollectionLinks } from '../../src/features/agents/collectionLinks';
import { ProposalCard } from '../../src/features/agents/ProposalCard';
import { resetProposalStore } from '../../src/features/agents/proposalStore';
import type { ProposalActions } from '../../src/features/agents/useProposalActions';
import type { AgentCallRow, CollectionTab, ConnectionSummary } from '@shared/types';

afterEach(() => {
  cleanup();
  uninstallAtelierMock();
  resetProposalStore();
  vi.restoreAllMocks();
});

async function openCallDetail(call: AgentCallRow, connection: ConnectionSummary) {
  const USERS = collectionTabFixture({ id: 't-users', dbName: 'shop', collection: 'users', position: 0, isActive: true });
  const ORDERS = collectionTabFixture({ id: 't-orders', dbName: 'shop', collection: 'orders', position: 1 });
  const openCollection = vi.fn(async (): Promise<CollectionTab> => {
    USERS.isActive = false;
    ORDERS.isActive = true;
    return ORDERS;
  });
  mountAgentsWorkspace({
    tabs: [USERS, ORDERS],
    connections: [connection],
    state: agentState({ sessions: [liveSession({ id: 's1', tokenId: 't-a' })], tokens: [token('t-a', 'laptop-claude')] }),
    overrides: {
      tabs: { openCollection, setActive: async (id: string) => ({ id }) },
      agentAccess: { listCalls: async (q) => (q.before ? [] : [call]) },
    },
  });
  await screen.findByRole('tab', { name: /users/ });
  act(() => requestAgentsPage({ kind: 'session', sessionId: 's1', tokenId: 't-a' }));
  const row = await screen.findByTestId('activity-row');
  fireEvent.click(row);
  return { row, openCollection };
}

describe('Open collection on a call', () => {
  const distinctCall = callRow({
    connectionId: 'c1',
    tool: 'distinct',
    request: JSON.stringify({ connectionId: 'c1', database: 'shop', collection: 'orders', field: 'status' }),
    database: 'shop',
    collection: 'orders',
  });

  it('is offered on a tool that has no Open as query, and brings the collection forward on an open Connection', async () => {
    const { row, openCollection } = await openCallDetail(distinctCall, connectionFixture({ id: 'c1', status: 'connected' }));
    expect(within(row).queryByRole('button', { name: 'Open as query' })).toBeNull();
    fireEvent.click(within(row).getByRole('button', { name: 'Open collection' }));
    await waitFor(() => expect(openCollection).toHaveBeenCalledWith(expect.objectContaining({ connectionId: 'c1', dbName: 'shop', collection: 'orders', reuseExisting: true })));
    await waitFor(() => expect(screen.getByRole('tab', { name: /orders/, selected: true })).toBeTruthy());
  });

  it('is held, with its reason, while the Connection is not open, and stays reachable by keyboard', async () => {
    const { row, openCollection } = await openCallDetail(distinctCall, connectionFixture({ id: 'c1', status: 'disconnected' }));
    const button = within(row).getByRole('button', { name: 'Open collection' });
    expect(button.getAttribute('title')).toBe('Open the Connection first');
    expect(button.getAttribute('aria-disabled')).toBe('true');
    // Not natively disabled: it keeps its place in the tab order.
    expect((button as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(button);
    await act(async () => new Promise((r) => setTimeout(r, 20)));
    expect(openCollection).not.toHaveBeenCalled();
  });

  it('is absent on a call that names no collection', async () => {
    const { row } = await openCallDetail(
      callRow({ connectionId: 'c1', tool: 'list_databases', database: null, collection: null, request: '{"connectionId":"c1"}' }),
      connectionFixture({ id: 'c1', status: 'connected' }),
    );
    expect(within(row).queryByRole('button', { name: 'Open collection' })).toBeNull();
  });
});

describe('the Proposal card links', () => {
  function mount(isOpen: boolean) {
    installAtelierMock({
      agentProposals: { list: async () => [], check: async () => ({ kind: 'not-open' as const, connectionName: 'Shop (prod)' }) },
    });
    const open = vi.fn();
    const links: CollectionLinks = { open, isConnectionOpen: (id) => isOpen && id === 'c-shop' };
    const actions = { busy: false } as ProposalActions;
    render(
      <CollectionLinksContext.Provider value={links}>
        <ProposalCard proposal={proposal({ sourceDb: 'shop', sourceCollection: 'orders', targetDb: 'crm', targetCollection: 'customers' })} actions={actions} />
      </CollectionLinksContext.Provider>,
    );
    return open;
  }

  it('opens the source and the target collection on an open Connection', () => {
    const open = mount(true);
    fireEvent.click(screen.getByRole('button', { name: 'Open source collection' }));
    expect(open).toHaveBeenLastCalledWith({ connectionId: 'c-shop', database: 'shop', collection: 'orders' });
    fireEvent.click(screen.getByRole('button', { name: 'Open target collection' }));
    expect(open).toHaveBeenLastCalledWith({ connectionId: 'c-shop', database: 'crm', collection: 'customers' });
  });

  it('holds both with the same reason while the Connection is not open', () => {
    const open = mount(false);
    for (const name of ['Open source collection', 'Open target collection']) {
      const link = screen.getByRole('button', { name });
      expect(link.getAttribute('title')).toBe('Open the Connection first');
      fireEvent.click(link);
    }
    expect(open).not.toHaveBeenCalled();
  });
});
