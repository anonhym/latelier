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
 * The navigator roots the Connections in use (W01 §16.3): open ones first, then
 * behind an inert rule the closed ones with a tab, then the pinned ones. Any
 * other saved Connection has no root.
 */

const PROD = connectionFixture({ id: 'c1', name: 'Prod', color: '#1A6835', familyName: 'Acme' });
const SAVED_A = connectionFixture({ id: 'c2', name: 'Alpha', status: 'unknown' });
const SAVED_B = connectionFixture({ id: 'c3', name: 'Bravo', status: 'unknown' });
const DORMANT = connectionFixture({ id: 'c4', name: 'Delta', status: 'unknown' });

/** Every fixture has a tab, unless a test says otherwise. */
const ALL_TABS = new Set(['c1', 'c2', 'c3', 'c4']);
const NO_TABS = new Set<string>();

const pins = (...ids: string[]) => ({
  get: (async (key: string) => (key === 'ui.connections.pinned' ? ids : null)) as never,
});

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
    connections: [SAVED_A, PROD, DORMANT, SAVED_B],
    connectionsWithTabs: ALL_TABS,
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
  it('lists the open root first, then the ones with a tab in today\'s order, with one rule between', () => {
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

  it('keeps the rule neutral, not in the colour of the expanded root above it', async () => {
    install();
    mount({ connections: [PROD, SAVED_A] });
    await userEvent.click(screen.getAllByTestId('nav-connection')[0]);
    await waitFor(() => expect(screen.getAllByTestId('nav-connection')[0].getAttribute('aria-expanded')).toBe('true'));
    const rail = (testId: string) => screen.getAllByTestId(testId)[0].closest<HTMLElement>('[style*="border-left"]')!.style.borderLeft;
    expect(rail('nav-section-divider')).not.toBe(rail('nav-connection'));
    expect(rail('nav-section-divider')).toContain('var(');
  });

  it('draws no rule when every root is open, or when none is', () => {
    install();
    const { unmount } = mount({ connections: [PROD] });
    expect(screen.queryByTestId('nav-section-divider')).toBeNull();
    unmount();
    mount({ connections: [SAVED_A, SAVED_B] });
    expect(screen.queryByTestId('nav-section-divider')).toBeNull();
    expect(names()).toEqual(['c2', 'c3']);
  });

  it('after a restart, leaves out a saved Connection with no tab and no pin, and puts the pinned one last', async () => {
    install({ prefs: pins('c2') });
    mount({ connectionsWithTabs: new Set(['c4']) });

    await waitFor(() => expect(names()).toEqual(['c1', 'c4', 'c2']));
    expect(screen.getAllByTestId('nav-section-divider')).toHaveLength(1);
  });

  it('draws a closed Connection with both a tab and a pin once, among those with tabs', async () => {
    install({ prefs: pins('c4', 'c2') });
    mount({ connectionsWithTabs: new Set(['c3', 'c4']) });

    await waitFor(() => expect(names()).toEqual(['c1', 'c4', 'c3', 'c2']));
  });

  it('marks a pinned root, open or closed, with a pin and in its name', async () => {
    install({ prefs: pins('c1', 'c2') });
    mount();

    await waitFor(() => expect(within(navigatorRoot('Alpha')).getByTestId('nav-connection-pin')).toBeTruthy());
    expect(navigatorRoot('Alpha').getAttribute('aria-label')).toContain('Pinned');
    expect(within(navigatorRoot('Prod')).getByTestId('nav-connection-pin')).toBeTruthy();
    expect(within(navigatorRoot('Bravo')).queryByTestId('nav-connection-pin')).toBeNull();
    expect(navigatorRoot('Bravo').getAttribute('aria-label')).not.toContain('Pinned');
  });

  it('keeps the read-only badge last on the row, after the pin, the status and the count', async () => {
    install({ prefs: pins('c1', 'c2') });
    mount({
      connections: [{ ...PROD, readOnly: true }, { ...SAVED_A, readOnly: true }, { ...SAVED_B, readOnly: true, status: 'error' }],
      focusedConnectionId: 'c1',
    });

    await screen.findByText('1 database');
    await waitFor(() => expect(within(navigatorRoot('Alpha')).getByTestId('nav-connection-pin')).toBeTruthy());
    for (const name of ['Prod', 'Alpha', 'Bravo']) expect(navigatorRoot(name).lastElementChild?.textContent).toBe('RO');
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
    // A ring in its own colour, lifted in the dark theme as a tab's dot is.
    const ring = within(alpha).getByTestId('nav-connection-dot').style;
    expect(ring.background).not.toContain('color-mix');
    expect(ring.border).toContain('var(--atelier-conn-lift)');
    expect(ring.border).toContain(SAVED_A.color);
    expect(alpha.textContent).not.toMatch(/not connected/i);
    expect(within(prod).getByTestId('nav-connection-family').textContent).toBe('Acme');
    expect(within(alpha).queryByTestId('nav-connection-family')).toBeNull();
  });

  it('one click on a closed root connects it, expands it and marks it used', async () => {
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
    mount({ connections: [PROD, SAVED_A] });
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

describe('DbCollectionNavigator — no Connection in use', () => {
  const action = <button type="button">Open a connection</button>;
  const closed = { connections: [SAVED_A, SAVED_B], connectionsWithTabs: NO_TABS, emptyAction: action };
  const hint = () => screen.queryByTestId('nav-no-roots');

  it('says so and offers the list, outside the tree', async () => {
    install();
    mount(closed);

    await waitFor(() => expect(hint()?.textContent).toContain('No connection open.'));
    const button = within(hint()!).getByRole('button', { name: 'Open a connection' });
    expect(screen.getByRole('tree').contains(button)).toBe(false);
    expect(screen.queryAllByTestId('nav-connection')).toHaveLength(0);
  });

  it('waits for the tabs and the pins before saying so, so it never flashes at launch', async () => {
    let landPins!: (ids: string[]) => void;
    const pending = new Promise<string[]>((resolve) => {
      landPins = resolve;
    });
    install({ prefs: { get: ((key: string) => (key === 'ui.connections.pinned' ? pending : Promise.resolve(null))) as never } });
    const { rerender } = mount({ ...closed, connectionsWithTabs: undefined });
    const props = { ...closed, focusedConnectionId: null, activeDbName: null, activeCollection: null, onOpenCollection: vi.fn(), onOpenAggregation: vi.fn() };
    await act(async () => {});
    expect(hint()).toBeNull();

    rerender(<DbCollectionNavigator {...props} />);
    await act(async () => {});
    expect(hint()).toBeNull();

    await act(async () => landPins([]));
    expect(hint()).toBeTruthy();
  });

  it('still says so when the pins cannot be read', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    install({ prefs: { get: (async (key: string) => { if (key === 'ui.connections.pinned') throw new Error('locked'); return null; }) as never } });
    mount(closed);
    await waitFor(() => expect(hint()).toBeTruthy());
  });

  it('is not drawn while there is a root, a filter hides the only one, or nothing is saved', async () => {
    install({ prefs: pins('c2') });
    const { unmount } = mount(closed);
    await waitFor(() => expect(names()).toEqual(['c2']));
    expect(hint()).toBeNull();
    await userEvent.type(screen.getByLabelText('Filter collections'), 'ord');
    await waitFor(() => expect(screen.queryAllByTestId('nav-connection')).toHaveLength(0));
    expect(hint()).toBeNull();
    unmount();

    mount({ ...closed, connections: [] });
    await act(async () => {});
    expect(hint()).toBeNull();
  });

  it('takes the focus when the last root goes while the tree has it, and whenever focus is handed back to the empty tree', async () => {
    install();
    const props = { ...closed, focusedConnectionId: null, activeDbName: null, activeCollection: null, onOpenCollection: vi.fn(), onOpenAggregation: vi.fn() };
    const { rerender } = mount({ ...props, connections: [PROD] });
    await act(async () => {});
    screen.getByRole('tree').focus();

    rerender(<DbCollectionNavigator {...props} connections={[{ ...PROD, status: 'unknown' }]} />);
    const button = screen.getByRole('button', { name: 'Open a connection' });
    expect(document.activeElement).toBe(button);

    button.blur();
    // What a dialog opened from the tree does as it closes.
    act(() => screen.getByRole('tree').focus());
    expect(document.activeElement).toBe(button);
  });
});
