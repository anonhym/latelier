import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, act, waitFor, within, navigatorRoot } from '../helpers/render';
import userEvent from '@testing-library/user-event';
import {
  DbCollectionNavigator,
  type DbCollectionNavigatorProps,
} from '../../src/pages/Workspace/DbCollectionNavigator';
import { connectionFixture, installAtelierMock, uninstallAtelierMock } from '../helpers/atelierMock';
import type { CollectionInfo } from '../../shared/ipc';

/**
 * The navigator roots every saved Connection: open ones first, then the
 * not-open ones (Dormant and Saved) dimmed, pinned first, behind an inert rule.
 */

const PROD = connectionFixture({ id: 'c1', name: 'Prod', color: '#1A6835', familyName: 'Acme' });
const SAVED_A = connectionFixture({ id: 'c2', name: 'Alpha', status: 'unknown' });
const SAVED_B = connectionFixture({ id: 'c3', name: 'Bravo', status: 'unknown' });
const DORMANT = connectionFixture({ id: 'c4', name: 'Delta', status: 'unknown' });

const colls = (...names: string[]): CollectionInfo[] =>
  names.map((n) => ({
    name: n,
    type: 'collection' as const,
    documentCount: 0,
    sizeBytes: 0,
    indexCount: 0,
    capped: false,
  }));

function mount(props: Partial<DbCollectionNavigatorProps> = {}) {
  const baseProps: DbCollectionNavigatorProps = {
    connectionsWithTabs: new Set(['c4']),
    connections: [SAVED_A, PROD, DORMANT, SAVED_B],
    focusedConnectionId: null,
    activeDbName: null,
    activeCollection: null,
    onOpenCollection: vi.fn(),
    onOpenAggregation: vi.fn(),
    ...props,
  };
  return render(<DbCollectionNavigator {...baseProps} />);
}

const names = () =>
  screen.getAllByTestId('nav-connection').map((r) => r.getAttribute('data-connection-id'));

function install(overrides: Parameters<typeof installAtelierMock>[0] = {}) {
  return installAtelierMock({
    meta: {
      listDatabases: async () => [{ name: 'shop', sizeOnDisk: 1, empty: false }],
      listCollections: async () => colls('orders'),
    },
    ...overrides,
  });
}

afterEach(() => {
  uninstallAtelierMock();
  vi.restoreAllMocks();
});

describe('DbCollectionNavigator — roots for closed Connections', () => {
  it('lists the open root first, then Dormant and Saved in today\'s order, with one rule between', () => {
    install();
    mount();

    expect(names()).toEqual(['c1', 'c2', 'c4', 'c3']);
    const rows = screen.getAllByRole('treeitem').map((r) => r.getAttribute('data-connection-id'));
    expect(rows).toEqual(['c1', 'c2', 'c4', 'c3']);
    const dividers = screen.getAllByTestId('nav-section-divider');
    expect(dividers).toHaveLength(1);
    expect(dividers[0].getAttribute('aria-hidden')).toBe('true');
    const all = screen.getByRole('tree').querySelectorAll('[data-testid="nav-connection"], [data-testid="nav-section-divider"]');
    expect(Array.from(all).map((e) => e.getAttribute('data-testid'))).toEqual([
      'nav-connection',
      'nav-section-divider',
      'nav-connection',
      'nav-connection',
      'nav-connection',
    ]);
  });

  it('draws no rule when every root is open, or when none is', () => {
    install();
    const { unmount } = mount({ connections: [PROD] });
    expect(screen.queryByTestId('nav-section-divider')).toBeNull();
    unmount();
    mount({ connections: [SAVED_A, SAVED_B], connectionsWithTabs: new Set() });
    expect(screen.queryByTestId('nav-section-divider')).toBeNull();
    expect(names()).toEqual(['c2', 'c3']);
  });

  it('puts pinned closed roots first within the closed section', async () => {
    install({
      prefs: {
        get: (async (key: string) => (key === 'ui.connections.pinned' ? ['c3'] : null)) as never,
      },
    });
    mount();

    await waitFor(() => expect(names()).toEqual(['c1', 'c3', 'c2', 'c4']));
  });

  it('dims a closed root with muted text, and renders its dot and Family name', () => {
    install();
    mount();

    const prod = navigatorRoot('Prod');
    const alpha = navigatorRoot('Alpha');
    expect(prod.style.color).toBe('var(--atelier-text)');
    expect(alpha.style.color).toBe('var(--atelier-text-muted)');
    expect(alpha.style.opacity).toBe('');
    expect(alpha.getAttribute('aria-label')).toContain('Not connected');
    expect(within(prod).getByTestId('nav-connection-dot').style.background).toContain('#1A6835');
    expect(within(alpha).getByTestId('nav-connection-dot').style.border).toContain('var(--atelier-text-ghost)');
    expect(within(prod).getByTestId('nav-connection-family').textContent).toBe('Acme');
    expect(within(alpha).queryByTestId('nav-connection-family')).toBeNull();
  });

  it('one click on a Saved root connects it, expands it and marks it used', async () => {
    const connect = vi.fn(async (id: string) => ({ id, status: 'connecting' as const }));
    const touchUsed = vi.fn(async (id: string) => ({ id }));
    install({ mongo: { connect }, conn: { touchUsed } as never });
    mount();

    expect(navigatorRoot('Alpha').getAttribute('aria-expanded')).toBe('false');
    await act(async () => {
      fireEvent.click(navigatorRoot('Alpha'));
    });

    expect(connect).toHaveBeenCalledWith('c2');
    expect(touchUsed).toHaveBeenCalledWith('c2');
    expect(navigatorRoot('Alpha').getAttribute('aria-expanded')).toBe('true');
  });

  it('collapsing an expanded root does not connect or mark it again', async () => {
    const connect = vi.fn(async (id: string) => ({ id, status: 'connecting' as const }));
    const touchUsed = vi.fn(async (id: string) => ({ id }));
    install({ mongo: { connect }, conn: { touchUsed } as never });
    mount();

    await act(async () => {
      fireEvent.click(navigatorRoot('Alpha'));
    });
    await act(async () => {
      fireEvent.click(navigatorRoot('Alpha'));
    });

    expect(connect).toHaveBeenCalledTimes(1);
    expect(touchUsed).toHaveBeenCalledTimes(1);
  });

  it('hides the closed roots, and the rule, while the collection filter has text', async () => {
    install();
    mount({ focusedConnectionId: 'c1' });
    await screen.findByTestId('nav-db-shop');

    await userEvent.type(screen.getByLabelText('Filter collections'), 'ord');

    await waitFor(() => expect(names()).toEqual(['c1']));
    expect(screen.queryByTestId('nav-section-divider')).toBeNull();

    await userEvent.clear(screen.getByLabelText('Filter collections'));
    await waitFor(() => expect(names()).toEqual(['c1', 'c2', 'c4', 'c3']));
  });

  it('arrow keys step from the last open root to the first closed one, skipping the rule', async () => {
    install();
    mount({ connections: [PROD, SAVED_A], connectionsWithTabs: new Set() });
    const tree = screen.getByRole('tree');

    await userEvent.setup().click(tree);
    fireEvent.keyDown(tree, { key: 'ArrowDown' });
    expect(tree.getAttribute('aria-activedescendant')).toBe('navigator-row-conn:c1');
    fireEvent.keyDown(tree, { key: 'ArrowDown' });
    expect(tree.getAttribute('aria-activedescendant')).toBe('navigator-row-conn:c2');
    fireEvent.keyDown(tree, { key: 'ArrowUp' });
    expect(tree.getAttribute('aria-activedescendant')).toBe('navigator-row-conn:c1');
  });
});
