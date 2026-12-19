// The one Agents tab (X30 §4, W01 §15): renderer-only, never sent to tabs:*,
// always last, counted last by ⌘1–⌘9 and ⌘⌥←/→, closed by ⌘W without
// leaving the mode, and it never moves the stored tabs' focus.
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor, within } from '../helpers/render';
import { collectionTabFixture, uninstallAtelierMock } from '../helpers/atelierMock';
import { agentState, liveSession, mountAgentsWorkspace, token } from '../helpers/agentsWorkspace';
import { installAtelierMock } from '../helpers/atelierMock';
import { render } from '../helpers/render';
import { contentResized, installScrollClamp, setScrollLimit } from '../helpers/scrollClamp';
import { callRow } from '../helpers/agentProposalFixture';
import { AgentsTab } from '../../src/features/agents/AgentsTab';
import { useAgentAccessRead } from '../../src/features/agentAccess/useAgentAccessState';
import { requestAgentsPage, takeAgentsPageRequest } from '../../src/features/agents/agentsNav';
import type { IpcApi } from '@shared/ipc';
import type { WorkspaceTab } from '@shared/types';

afterEach(() => {
  uninstallAtelierMock();
  vi.restoreAllMocks();
});

const TABS = [
  collectionTabFixture({ id: 't1', collection: 'users', position: 0, isActive: true }),
  collectionTabFixture({ id: 't2', collection: 'orders', position: 1 }),
];

/**
 * Records every `api.tabs.*` call from here on, except a stored tab saving
 * its own state: a collection tab's first query run lands a debounced
 * `tabs.update` of its own, whenever the machine gets to it.
 */
function watchTabs(api: IpcApi): string[] {
  const calls: string[] = [];
  const stored = new Set(TABS.map((t) => t.id));
  const tabs = api.tabs as unknown as Record<string, unknown>;
  for (const [name, fn] of Object.entries(tabs)) {
    if (typeof fn !== 'function') continue;
    tabs[name] = (...args: unknown[]) => {
      if (!(name === 'update' && stored.has(args[0] as string))) calls.push(`tabs.${name}(${JSON.stringify(args[0] ?? null)})`);
      return (fn as (...a: unknown[]) => unknown)(...args);
    };
  }
  return calls;
}

const strip = () => screen.findByRole('tablist', { name: 'Open tabs' });
const agentsSegment = async () =>
  within(await screen.findByRole('tablist', { name: 'Sidebar mode' })).getByRole('tab', { name: /^Agents/ });
const mod = (key: string, extra: Record<string, boolean> = {}) => fireEvent.keyDown(window, { key, metaKey: true, ...extra });

async function mountWithAgentsTab() {
  const ws = mountAgentsWorkspace({ tabs: TABS, state: agentState({ tokens: [token('t-a', 'laptop-claude')] }) });
  await within(await strip()).findByRole('tab', { name: /users/ });
  const calls = watchTabs(ws.api);
  fireEvent.click(await agentsSegment());
  await screen.findByTestId('agents-tab');
  return { ...ws, calls };
}

describe('the Agents tab', () => {
  it('is drawn last, and opening other Agents pages reuses it', async () => {
    const { calls } = await mountWithAgentsTab();
    const tabs = within(await strip()).getAllByRole('tab');
    expect(tabs[tabs.length - 1]).toBe(screen.getByTestId('agents-tab'));
    fireEvent.click(screen.getByRole('button', { name: 'Setup & capabilities' }));
    await screen.findByTestId('agents-setup-capabilities');
    fireEvent.click(screen.getByTestId('agents-sidebar-agent'));
    await screen.findByTestId('agents-page-agent');
    expect(screen.getAllByTestId('agents-tab')).toHaveLength(1);
    expect(screen.getByRole('tab', { name: 'Agents · laptop-claude' })).toBe(screen.getByTestId('agents-tab'));
    expect(calls).toEqual([]);
  });

  it('is not draggable, and no stored tab is selected while it is in front', async () => {
    await mountWithAgentsTab();
    const tab = screen.getByTestId('agents-tab');
    expect(tab.getAttribute('draggable')).toBe('false');
    const selected = within(await strip())
      .getAllByRole('tab')
      .filter((t) => t.getAttribute('aria-selected') === 'true');
    expect(selected).toEqual([tab]);
    expect(screen.getByTestId('agents-breadcrumb').textContent).toBe('Agents›Home');
  });

  it('draws its breadcrumb at the top of the page, and none in the title bar (W01 §16.5)', async () => {
    await mountWithAgentsTab();
    const panel = screen.getByTestId('agents-tab-panel');
    const crumbs = within(panel).getByTestId('agents-breadcrumb');
    expect(panel.contains(crumbs)).toBe(true);
    // First thing in the page's content, ahead of the page itself.
    expect(panel.querySelector('[data-testid]')).toBe(crumbs);
    expect(within(screen.getByRole('banner')).queryByRole('navigation', { name: 'Location' })).toBeNull();
    // Agents mode has no Switcher trigger: that row belongs to Databases mode.
    expect(screen.queryByRole('button', { name: 'Open connection' })).toBeNull();
  });

  it('makes every crumb but the last a link to its page, the last the current page (X30 §19.8)', async () => {
    await mountWithAgentsTab();
    fireEvent.click(screen.getByRole('button', { name: 'Setup & capabilities' }));
    await screen.findByTestId('agents-setup-capabilities');
    const crumbs = screen.getByTestId('agents-breadcrumb');
    expect(within(crumbs).getAllByRole('button').map((b) => b.textContent)).toEqual(['Agents']);
    expect(crumbs.querySelector('[aria-current="page"]')?.textContent).toBe('Setup & capabilities');
    expect(within(crumbs).queryByRole('button', { name: 'Setup & capabilities' })).toBeNull();
    expect(within(screen.getByTestId('agents-tab-panel')).getByTestId('agents-breadcrumb')).toBe(crumbs);
    fireEvent.click(within(crumbs).getByRole('button', { name: 'Agents' }));
    await screen.findByTestId('agents-home');
    expect(screen.getByTestId('agents-breadcrumb').textContent).toBe('Agents›Home');
    // On Home, only the Agents crumb is a link; Home is the page in front.
    expect(within(screen.getByTestId('agents-breadcrumb')).getAllByRole('button').map((b) => b.textContent)).toEqual(['Agents']);
  });

  it("opens the Agent's page from a session's Agent crumb", async () => {
    mountAgentsWorkspace({
      tabs: TABS,
      state: agentState({ tokens: [token('t1', 'laptop-claude')], sessions: [liveSession({ id: 's1', tokenId: 't1', tokenName: 'laptop-claude' })] }),
    });
    await within(await strip()).findByRole('tab', { name: /users/ });
    fireEvent.click(await agentsSegment());
    fireEvent.click(await screen.findByTestId('agents-sidebar-live-session'));
    await screen.findByTestId('agents-page-session');
    const crumbs = screen.getByTestId('agents-breadcrumb');
    expect(within(crumbs).getAllByRole('button').map((b) => b.textContent)).toEqual(['Agents', 'laptop-claude']);
    // The strip names only the Agent; the full label is the accessible name.
    const tab = screen.getByTestId('agents-tab');
    expect(tab.textContent).toBe('Agents · laptop-claude');
    expect(tab.getAttribute('aria-label')!.startsWith('Agents · laptop-claude · ')).toBe(true);
    fireEvent.click(within(crumbs).getByRole('button', { name: 'laptop-claude' }));
    await screen.findByTestId('agents-page-agent');
    expect(screen.getByTestId('agents-breadcrumb').textContent).toBe('Agents›laptop-claude');
  });

  it('⌘1–⌘9 count it last, and choosing a stored tab keeps the mode', async () => {
    const { calls } = await mountWithAgentsTab();
    mod('1');
    await waitFor(() => expect(screen.getByTestId('agents-tab').getAttribute('aria-selected')).toBe('false'));
    expect(calls).toContain('tabs.setActive("t1")');
    expect(screen.getByTestId('agents-sidebar')).toBeTruthy();
    calls.splice(0);
    mod('3');
    await waitFor(() => expect(screen.getByTestId('agents-tab').getAttribute('aria-selected')).toBe('true'));
    expect(calls).toEqual([]);
  });

  it('⌘⌥→ and ⌘⌥← step through it in its place, wrapping', async () => {
    const { calls } = await mountWithAgentsTab();
    mod('ArrowRight', { altKey: true });
    await waitFor(() => expect(calls).toContain('tabs.setActive("t1")'));
    calls.splice(0);
    mod('ArrowLeft', { altKey: true });
    await waitFor(() => expect(screen.getByTestId('agents-tab').getAttribute('aria-selected')).toBe('true'));
    expect(calls).toEqual([]);
  });

  it('⌘W closes it, leaves the mode, and the stored tab behind it comes back without being asked for', async () => {
    const { calls } = await mountWithAgentsTab();
    mod('w');
    await waitFor(() => expect(screen.queryByTestId('agents-tab')).toBeNull());
    expect(screen.getByTestId('agents-sidebar')).toBeTruthy();
    expect(calls).toEqual([]);
    expect(within(await strip()).getByRole('tab', { name: /users/ }).getAttribute('aria-selected')).toBe('true');
  });

  it('its close button closes it, and the next switch to Agents opens it again on the page it showed', async () => {
    await mountWithAgentsTab();
    fireEvent.click(screen.getByRole('button', { name: 'Setup & capabilities' }));
    await screen.findByTestId('agents-setup-capabilities');
    fireEvent.click(screen.getByRole('button', { name: 'Close Agents tab' }));
    await waitFor(() => expect(screen.queryByTestId('agents-tab')).toBeNull());
    fireEvent.click(within(await screen.findByRole('tablist', { name: 'Sidebar mode' })).getByRole('tab', { name: /^Databases/ }));
    fireEvent.click(await agentsSegment());
    expect(await screen.findByTestId('agents-setup-capabilities')).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Agents · Setup & capabilities' })).toBeTruthy();
  });

  it('clicking a stored tab steps it back, and clicking it brings it forward again, never through tabs:*', async () => {
    const { calls } = await mountWithAgentsTab();
    fireEvent.click(within(await strip()).getByRole('tab', { name: /orders/ }));
    await waitFor(() => expect(screen.getByTestId('agents-tab').getAttribute('aria-selected')).toBe('false'));
    calls.splice(0);
    fireEvent.click(screen.getByTestId('agents-tab'));
    await waitFor(() => expect(screen.getByTestId('agents-tab').getAttribute('aria-selected')).toBe('true'));
    expect(calls).toEqual([]);
  });

  it('focused at quit, the next launch has no Agents tab and the last focused stored tab in front', async () => {
    const rows = storedRows();
    mountAgentsWorkspace({ tabs: rows.list(), overrides: { tabs: rows.api } });
    fireEvent.click(within(await strip()).getByRole('tab', { name: /orders/ }));
    fireEvent.click(await agentsSegment());
    await waitFor(() => expect(screen.getByTestId('agents-tab').getAttribute('aria-selected')).toBe('true'));
    // Quit with the Agents tab in front, and launch again on what was stored.
    cleanup();
    mountAgentsWorkspace({ tabs: rows.list(), overrides: { tabs: rows.api } });
    await waitFor(() => expect(within(screen.getByRole('tablist', { name: 'Open tabs' })).getByRole('tab', { name: /orders/ }).getAttribute('aria-selected')).toBe('true'));
    expect(screen.queryByTestId('agents-tab')).toBeNull();
  });

  it('a page asked for before the stored tabs load stays in front once they do', async () => {
    let release!: () => void;
    const loaded = new Promise<void>((r) => (release = r));
    requestAgentsPage({ kind: 'setup' });
    mountAgentsWorkspace({
      tabs: TABS,
      overrides: {
        tabs: {
          list: async () => {
            await loaded;
            return TABS;
          },
        },
      },
    });
    // The list resolves after the request was taken: the stored tab's focus arriving must not step it back.
    await act(async () => release());
    await within(await strip()).findByRole('tab', { name: /users/ });
    await screen.findByTestId('agents-setup-capabilities');
    expect(screen.getByTestId('agents-tab').getAttribute('aria-selected')).toBe('true');
    expect(screen.getByTestId('agents-setup-capabilities')).toBeTruthy();
    expect(takeAgentsPageRequest()).toBeNull();
  });

  it('closing the stored tab behind it keeps the Agents tab in front', async () => {
    const rows = storedRows();
    mountAgentsWorkspace({ tabs: rows.list(), overrides: { tabs: rows.api } });
    await within(await strip()).findByRole('tab', { name: /users/ });
    fireEvent.click(await agentsSegment());
    await screen.findByTestId('agents-tab');
    const users = within(await strip()).getByRole('tab', { name: /users/ });
    fireEvent.click(within(users).getByRole('button', { name: /^Close / }));
    await waitFor(() => expect(within(screen.getByRole('tablist', { name: 'Open tabs' })).queryByRole('tab', { name: /users/ })).toBeNull());
    expect(screen.getByTestId('agents-tab').getAttribute('aria-selected')).toBe('true');
    expect(screen.getByTestId('agents-tab-panel')).toBeTruthy();
  });

  it('⌥1–⌥3 and ⌘⇧B leave the hidden stored tab alone', async () => {
    const { api } = await mountWithAgentsTab();
    await new Promise((r) => setTimeout(r, 300));
    const update = vi.spyOn(api.tabs, 'update');
    fireEvent.keyDown(window, { key: '∑', code: 'Digit2', altKey: true });
    fireEvent.keyDown(window, { key: 'B', metaKey: true, shiftKey: true });
    await new Promise((r) => setTimeout(r, 400));
    expect(JSON.stringify(update.mock.calls)).not.toMatch(/activeView|builderCollapsed/);
    expect(screen.getByTestId('agents-tab').getAttribute('aria-selected')).toBe('true');
  });
});

describe("Home's Agent activity", () => {
  it('is read once for the run, not again each time Home comes back', async () => {
    const listCalls = vi.fn(async () => []);
    mountAgentsWorkspace({ tabs: TABS, state: agentState({ tokens: [token('t-a', 'laptop-claude')] }), overrides: { agentAccess: { listCalls } } });
    await within(await strip()).findByRole('tab', { name: /users/ });
    fireEvent.click(await agentsSegment());
    await screen.findByTestId('agents-connection-row');
    await waitFor(() => expect(listCalls).toHaveBeenCalledTimes(1));
    fireEvent.click(within(await strip()).getByRole('tab', { name: /orders/ }));
    await waitFor(() => expect(screen.queryByTestId('agents-tab-panel')).toBeNull());
    fireEvent.click(screen.getByTestId('agents-tab'));
    await screen.findByTestId('agents-connection-row');
    // By label: a role query over Home trips a jsdom CSS-clone bug on its tinted rows.
    fireEvent.click(screen.getByLabelText('Setup & capabilities'));
    await screen.findByTestId('agents-setup-capabilities');
    fireEvent.click(screen.getByTestId('agents-sidebar-home'));
    await screen.findByTestId('agents-connection-row');
    await new Promise((r) => setTimeout(r, 50));
    expect(listCalls).toHaveBeenCalledTimes(1);
  });
});

/** Stored tabs that remember focus and closes, as main does across a quit. */
function storedRows() {
  let rows: WorkspaceTab[] = TABS.map((t) => ({ ...t }));
  const focus = (id: string) => (rows = rows.map((t) => ({ ...t, isActive: t.id === id })));
  return {
    list: () => rows,
    api: {
      list: async () => rows,
      setActive: async (id: string) => {
        focus(id);
        return { id };
      },
      close: async (id: string) => {
        const wasActive = rows.find((t) => t.id === id)?.isActive;
        rows = rows.filter((t) => t.id !== id);
        if (wasActive && rows[0]) focus(rows[0].id);
        return { newActiveId: rows.find((t) => t.isActive)?.id ?? null };
      },
    },
  };
}

describe('a failed read of Agent Access state (X30 §5)', () => {
  /** The Agents tab fed the way the Workspace feeds it. */
  function Fed() {
    const { state, failed, retry } = useAgentAccessRead();
    return (
      <AgentsTab
        page={{ kind: 'home' }}
        state={state}
        stateFailed={failed}
        onRetryState={retry}
        connections={[]}
        onNavigate={() => {}}
        onRefine={() => {}}
        views={new Map()}
        onViewChange={() => {}}
        openConnection={() => {}}
        connectDrafts={new Map()}
        onConnectAction={() => {}}
        activity={new Map()}
        onRetryActivity={() => {}}
        onOpenQuery={() => {}}
        onOpenCollection={() => {}}
      />
    );
  }

  it('says so with a Retry, never "Loading…" forever, and reads again on Retry', async () => {
    let failing = true;
    const getState = vi.fn(async () => {
      if (failing) throw new Error('ipc closed');
      return agentState();
    });
    installAtelierMock({ agentAccess: { getState, onState: () => () => {}, listSessions: async () => [] } });
    render(<Fed />);
    expect((await screen.findByRole('alert')).textContent).toContain('Could not read Agent Access state.');
    expect(screen.queryByText('Loading…')).toBeNull();
    failing = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByTestId('agents-home');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(getState).toHaveBeenCalledTimes(2);
  });

  it('shows Loading… while the first read is still out', async () => {
    installAtelierMock({ agentAccess: { getState: () => new Promise(() => {}), onState: () => () => {} } });
    render(<Fed />);
    expect(screen.getByText('Loading…')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('the Agents pages keep how they were left (X30 §5)', () => {
  const rows = ['k1', 'k2', 'k3'].map((id, i) => callRow({ id, ts: new Date(Date.now() - (i + 1) * 1000).toISOString() }));

  /** The whole Workspace, so the tab's own state is the real `useAgentsTab`, a stateful holder of the views. */
  async function mountWorkspace() {
    const ws = mountAgentsWorkspace({
      tabs: TABS,
      state: agentState({ tokens: [token('t-a', 'laptop-claude')] }),
      overrides: {
        agentAccess: {
          listCalls: async () => rows,
          listCallFacets: async () => ({ connections: [], tools: [], agents: [] }),
          onCall: () => () => {},
        } as never,
      },
    });
    await within(await strip()).findByRole('tab', { name: /users/ });
    fireEvent.click(await agentsSegment());
    await screen.findByTestId('agents-tab');
    return ws;
  }

  /** Another tab comes forward and the Agents tab is chosen again: the tab's body unmounts and mounts anew. */
  async function leaveAndReturn() {
    mod('1');
    await waitFor(() => expect(screen.queryByTestId('agents-tab-panel')).toBeNull());
    mod('3');
    await screen.findByTestId('agents-tab-panel');
  }

  const openActivity = async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'All activity' }));
    await screen.findByTestId('agents-page-activity');
  };

  it('brings back All activity\'s filter and its open call after another tab was in front', async () => {
    await mountWorkspace();
    await openActivity();
    fireEvent.click(screen.getByRole('radio', { name: 'Failed' }));
    fireEvent.click((await screen.findAllByTestId('activity-row')).find((r) => r.dataset.callId === 'k2')!);
    await waitFor(() => expect(screen.getAllByTestId('activity-row').find((r) => r.dataset.callId === 'k2')!.getAttribute('aria-expanded')).toBe('true'));
    await leaveAndReturn();
    await screen.findByTestId('agents-page-activity');
    expect((screen.getByRole('radio', { name: 'Failed' }) as HTMLInputElement).checked).toBe(true);
    await waitFor(() => expect(screen.getAllByTestId('activity-row').find((r) => r.dataset.callId === 'k2')!.getAttribute('aria-expanded')).toBe('true'));
    expect(screen.getAllByTestId('activity-row').find((r) => r.dataset.callId === 'k1')!.getAttribute('aria-expanded')).toBe('false');
  });

  it('keeps All activity\'s filters across Home, and a cleared filter stays cleared', async () => {
    await mountWorkspace();
    await openActivity();
    fireEvent.click(screen.getByRole('radio', { name: 'Refused' }));
    fireEvent.click(screen.getByTestId('agents-sidebar-home'));
    await screen.findByTestId('agents-home');
    await openActivity();
    expect((screen.getByRole('radio', { name: 'Refused' }) as HTMLInputElement).checked).toBe(true);
    // Setting the filters back to nothing is the user's own change, not a bare link to restore over.
    fireEvent.click(screen.getByRole('radio', { name: 'All' }));
    fireEvent.click(screen.getByTestId('agents-sidebar-home'));
    await screen.findByTestId('agents-home');
    await openActivity();
    expect((screen.getByRole('radio', { name: 'All' }) as HTMLInputElement).checked).toBe(true);
  });

  it('brings back where All activity\'s list was scrolled to', async () => {
    await mountWorkspace();
    await openActivity();
    await screen.findAllByTestId('activity-row');
    const list = screen.getByTestId('activity-scroll');
    list.scrollTop = 90;
    fireEvent.scroll(list);
    await leaveAndReturn();
    await screen.findAllByTestId('activity-row');
    await waitFor(() => expect(screen.getByTestId('activity-scroll').scrollTop).toBe(90));
  });

  it('brings back a session page\'s outcome filter', async () => {
    mountAgentsWorkspace({
      tabs: TABS,
      state: agentState({ tokens: [token('t1', 'laptop-claude')], sessions: [liveSession({ id: 's1', tokenId: 't1', tokenName: 'laptop-claude' })] }),
      overrides: { agentAccess: { listCalls: async () => rows, onCall: () => () => {} } as never },
    });
    await within(await strip()).findByRole('tab', { name: /users/ });
    fireEvent.click(await agentsSegment());
    fireEvent.click(await screen.findByTestId('agents-sidebar-live-session'));
    await screen.findByTestId('agents-page-session');
    fireEvent.click(within(screen.getByTestId('activity-outcome')).getByRole('radio', { name: 'Refused' }));
    fireEvent.click(screen.getByTestId('agents-sidebar-home'));
    await screen.findByTestId('agents-home');
    fireEvent.click(screen.getByTestId('agents-sidebar-live-session'));
    await screen.findByTestId('agents-page-session');
    expect((within(screen.getByTestId('activity-outcome')).getByRole('radio', { name: 'Refused' }) as HTMLInputElement).checked).toBe(true);
  });

  it('brings back an Agent page\'s sort and its scroll', async () => {
    await mountWorkspace();
    fireEvent.click(await screen.findByTestId('agents-sidebar-agent'));
    await screen.findByTestId('agents-page-agent');
    fireEvent.change(screen.getByLabelText('Sort by'), { target: { value: 'calls' } });
    const panel = screen.getByTestId('agents-tab-panel');
    panel.scrollTop = 140;
    fireEvent.scroll(panel);
    fireEvent.click(screen.getByTestId('agents-sidebar-home'));
    await screen.findByTestId('agents-home');
    expect(screen.getByTestId('agents-tab-panel').scrollTop).toBe(0);
    fireEvent.click(screen.getByTestId('agents-sidebar-agent'));
    await screen.findByTestId('agents-page-agent');
    expect((screen.getByLabelText('Sort by') as HTMLSelectElement).value).toBe('calls');
    expect(screen.getByTestId('agents-tab-panel').scrollTop).toBe(140);
  });
});

describe('a page whose content arrives after it mounts is scrolled back as it grows (X30 §5.0)', () => {
  let restoreDom: () => void;
  beforeEach(() => {
    restoreDom = installScrollClamp();
  });
  afterEach(() => restoreDom());

  async function mountOnAgentPage() {
    mountAgentsWorkspace({ tabs: TABS, state: agentState({ tokens: [token('t-a', 'laptop-claude')] }) });
    await within(await strip()).findByRole('tab', { name: /users/ });
    fireEvent.click(await agentsSegment());
    fireEvent.click(await screen.findByTestId('agents-sidebar-agent'));
    await screen.findByTestId('agents-page-agent');
    setScrollLimit('agents-tab-panel', 500);
    const panel = () => screen.getByTestId('agents-tab-panel');
    panel().scrollTop = 250;
    fireEvent.scroll(panel());
    fireEvent.click(screen.getByTestId('agents-sidebar-home'));
    await screen.findByTestId('agents-home');
    // The Agent's sessions are not read yet when the page comes back: the panel is still short.
    setScrollLimit('agents-tab-panel', 0);
    fireEvent.click(screen.getByTestId('agents-sidebar-agent'));
    await screen.findByTestId('agents-page-agent');
    expect(panel().scrollTop).toBe(0);
    return panel;
  }

  it('tries again when the content grows, until the saved offset is reached', async () => {
    const panel = await mountOnAgentPage();
    setScrollLimit('agents-tab-panel', 120);
    contentResized(panel().firstElementChild);
    expect(panel().scrollTop).toBe(120);
    setScrollLimit('agents-tab-panel', 500);
    contentResized(panel().firstElementChild);
    expect(panel().scrollTop).toBe(250);
    // Reached: later growth does not move it again.
    panel().scrollTop = 30;
    fireEvent.scroll(panel());
    contentResized(panel().firstElementChild);
    expect(panel().scrollTop).toBe(30);
  });

  it('stops at the first scroll the user makes', async () => {
    const panel = await mountOnAgentPage();
    setScrollLimit('agents-tab-panel', 100);
    panel().scrollTop = 40;
    fireEvent.scroll(panel());
    setScrollLimit('agents-tab-panel', 500);
    contentResized(panel().firstElementChild);
    expect(panel().scrollTop).toBe(40);
  });
});
