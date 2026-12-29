import { afterEach, describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { act, render, screen, waitFor, within } from '../helpers/render';
import { ConnectionSwitcher } from '../../src/features/connections/ConnectionSwitcher';
import Workspace from '../../src/pages/Workspace';
import { connectionFixture, installAtelierMock, uninstallAtelierMock } from '../helpers/atelierMock';
import type { ConnectionSummary } from '../../shared/types';

/** The sections of the `+ Open connection` list (X16 §13.3). */

const used = (day: number) => `2026-12-0${day}T10:00:00.000Z`;
const ALPHA = connectionFixture({ id: 'a', name: 'Alpha', status: 'unknown', lastUsedAt: used(1) });
const BRAVO = connectionFixture({ id: 'b', name: 'Bravo', status: 'connected', lastUsedAt: used(2) });
const CHARLIE = connectionFixture({ id: 'c', name: 'Charlie', status: 'unknown', readOnly: true });
const ALL = [CHARLIE, BRAVO, ALPHA];

const pins = (...ids: string[]) => ({
  get: (async (key: string) => (key === 'ui.connections.pinned' ? ids : null)) as never,
});

function mount(connections: ConnectionSummary[] = ALL, onSwitch = vi.fn()) {
  render(
    <ConnectionSwitcher
      connections={connections}
      onSwitch={onSwitch}
      onManage={vi.fn()}
      onDisconnect={vi.fn()}
      onEdit={vi.fn()}
      onDelete={vi.fn()}
      onExpand={vi.fn()}
    />,
  );
  return onSwitch;
}

async function open(): Promise<HTMLElement> {
  await userEvent.click(await screen.findByRole('button', { name: 'Open connection' }));
  return screen.findByRole('listbox', { name: 'Connections' });
}

const rowNames = (el: HTMLElement) => within(el).getAllByRole('option').map((o) => o.getAttribute('aria-label'));
const search = () => screen.getByRole('combobox', { name: 'Search connections' });
const activeRow = () => document.getElementById(search().getAttribute('aria-activedescendant') ?? '');

afterEach(() => {
  uninstallAtelierMock();
  vi.restoreAllMocks();
});

describe('ConnectionSwitcher — sections', () => {
  it('groups the empty search as Pinned, Recent and All, each named by its header and count', async () => {
    installAtelierMock({ prefs: pins('c') });
    mount();
    const listbox = await open();

    const groups = await waitFor(() => {
      const found = within(listbox).getAllByRole('group');
      expect(found).toHaveLength(3);
      return found;
    });
    expect(rowNames(within(listbox).getByRole('group', { name: 'Pinned 1' }))).toEqual(['Charlie']);
    expect(rowNames(within(listbox).getByRole('group', { name: 'Recent 2' }))).toEqual(['Bravo', 'Alpha']);
    expect(rowNames(within(listbox).getByRole('group', { name: 'All, A to Z 3' }))).toEqual(['Alpha', 'Bravo', 'Charlie']);
    // A listbox may own groups, and those only options.
    expect(Array.from(listbox.children)).toEqual(groups);
  });

  it('shows the host alone, with the version of a connected server in its tooltip', async () => {
    installAtelierMock();
    mount([{ ...BRAVO, serverVersion: '8.0.5' }, { ...ALPHA, serverVersion: '7.0.1' }]);
    const listbox = await open();
    const all = within(within(listbox).getByRole('group', { name: 'All, A to Z 2' }));
    expect(all.getByTitle(`${BRAVO.host} · MongoDB 8.0.5`).textContent).toBe(BRAVO.host);
    // A closed server's version may be out of date, so it is not shown at all.
    expect(all.getByTitle(ALPHA.host).textContent).toBe(ALPHA.host);
  });

  it('leaves out a section with nothing in it', async () => {
    installAtelierMock();
    mount([CHARLIE]);
    const listbox = await open();
    expect(within(listbox).getAllByRole('group')).toHaveLength(1);
    expect(within(listbox).getByRole('group', { name: 'All, A to Z 1' })).toBeTruthy();
  });

  it('walks rows, not Connections: one listed twice is two stops with two ids', async () => {
    installAtelierMock();
    const onSwitch = mount([ALPHA, CHARLIE]);
    const listbox = await open();
    const options = within(listbox).getAllByRole('option');
    expect(rowNames(listbox)).toEqual(['Alpha', 'Alpha', 'Charlie']);
    expect(new Set(options.map((o) => o.id)).size).toBe(3);

    const visited = [activeRow()];
    for (let i = 0; i < 3; i += 1) {
      await userEvent.keyboard('{ArrowDown}');
      visited.push(activeRow());
      // Only the highlighted row carries a menu, even with its twin on screen.
      expect(within(listbox).getAllByRole('button', { name: /^Actions for/ })).toHaveLength(1);
    }
    expect(visited).toEqual([options[0], options[1], options[2], options[0]]);

    await userEvent.keyboard('{ArrowUp}{Enter}');
    expect(onSwitch).toHaveBeenCalledWith('c');
  });

  it('describes each row by its own text, though a Connection is listed twice', async () => {
    installAtelierMock();
    mount([ALPHA]);
    const listbox = await open();
    const described = within(listbox).getAllByRole('option').map((o) => o.getAttribute('aria-describedby'));
    expect(new Set(described).size).toBe(2);
    for (const id of described) expect(document.getElementById(id!)?.textContent).toContain('Not connected');
  });

  it('drops the sections while searching: one flat list, each match once', async () => {
    installAtelierMock({ prefs: pins('a') });
    mount();
    const listbox = await open();
    await userEvent.type(search(), 'a');

    expect(within(listbox).queryAllByRole('group')).toHaveLength(0);
    expect(rowNames(listbox)).toEqual(['Alpha', 'Bravo', 'Charlie']);
    expect(activeRow()?.getAttribute('aria-label')).toBe('Alpha');

    await userEvent.clear(search());
    expect(within(listbox).getAllByRole('group').length).toBeGreaterThan(1);
  });

  it('badges a read-only row RO, and the pin on every row of a pinned Connection', async () => {
    installAtelierMock({ prefs: pins('c') });
    mount();
    const listbox = await open();
    await waitFor(() => expect(within(listbox).getAllByTitle('Pinned')).toHaveLength(2));
    const rows = within(listbox).getAllByRole('option', { name: 'Charlie' });
    for (const row of rows) expect(within(row).getByText('RO')).toBeTruthy();
    expect(within(listbox).getAllByText('RO')).toHaveLength(2);
  });
});

describe('the navigator with no Connection in use', () => {
  const closed = [ALPHA, CHARLIE];

  function mountWorkspace(touchUsed = vi.fn(async (id: string) => ({ id }))) {
    installAtelierMock({
      conn: { list: async () => closed, touchUsed: touchUsed as never },
      tabs: { list: async () => [] },
      mongo: { connect: vi.fn(async (id: string) => ({ id, status: 'connecting' as const })) },
    });
    render(
      <MemoryRouter initialEntries={['/workspace']}>
        <Workspace />
      </MemoryRouter>,
    );
  }

  it('its "Open a connection" opens the same list, beside the one "Open connection" trigger', async () => {
    mountWorkspace();
    await userEvent.click(await screen.findByRole('button', { name: 'Open a connection' }));
    const listbox = await screen.findByRole('listbox', { name: 'Connections' });
    expect(within(listbox).getByRole('group', { name: 'All, A to Z 2' })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Open connection' })).toHaveLength(1);
    // The canvas keeps its own way in.
    expect(screen.getByRole('button', { name: 'Select a connection' })).toBeTruthy();
  });

  it('puts a Connection first in Recent as soon as it has been opened', async () => {
    mountWorkspace();
    const listbox = await open();
    expect(rowNames(within(listbox).getByRole('group', { name: /^Recent/ }))).toEqual(['Alpha']);
    await userEvent.type(search(), 'charlie{Enter}');
    await waitFor(() => expect(screen.queryByRole('listbox', { name: 'Connections' })).toBeNull());
    await act(async () => {});

    expect(rowNames(within(await open()).getByRole('group', { name: /^Recent/ }))).toEqual(['Charlie', 'Alpha']);
  });
});
