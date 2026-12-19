import { describe, it, expect, vi, afterEach } from 'vitest';
import React from 'react';
import { render, screen, within, fireEvent } from '../helpers/render';
import { TabStrip } from '../../src/pages/Workspace/TabStrip';
import {
  collectionTabFixture,
  connectionFixture,
  installAtelierMock,
  uninstallAtelierMock,
} from '../helpers/atelierMock';
import type { ConnectionSummary, WorkspaceTab } from '@shared/types';

afterEach(() => {
  uninstallAtelierMock();
  vi.restoreAllMocks();
});

const connections: ConnectionSummary[] = [
  connectionFixture({ id: 'c1', name: 'Prod', color: '#7c6af7' }),
  connectionFixture({ id: 'c2', name: 'Staging', color: '#1A5068' }),
];

const coll = (id: string, connectionId: string, collection: string, position: number, extra: Partial<WorkspaceTab> = {}) =>
  collectionTabFixture({ id, connectionId, collection, position, ...extra } as never) as WorkspaceTab;

const baseTabs = (): WorkspaceTab[] => [
  coll('a', 'c1', 'alpha', 0),
  coll('b', 'c1', 'bravo', 1),
  coll('x', 'c2', 'xray', 2),
];

interface Overrides {
  tabs?: WorkspaceTab[];
  connections?: ConnectionSummary[];
  activeId?: string | null;
  agentsTab?: React.ComponentProps<typeof TabStrip>['agentsTab'];
  previewId?: string | null;
  isView?: (tab: WorkspaceTab) => boolean;
  onActivate?: (id: string) => void;
  onClose?: (id: string) => void;
}

function Strip(o: Overrides) {
  return (
    <TabStrip
      tabs={o.tabs ?? baseTabs()}
      connections={o.connections ?? connections}
      activeId={o.activeId === undefined ? 'a' : o.activeId}
      previewId={o.previewId ?? null}
      isView={o.isView}
      onKeep={() => {}}
      onActivate={o.onActivate ?? (() => {})}
      onClose={o.onClose ?? (() => {})}
      onReorder={() => {}}
      onOpenNewScript={() => {}}
      canReopen={false}
      onReopen={() => {}}
      onOpenCollectionPicker={() => {}}
      onNewAggregation={() => {}}
      onTogglePin={() => {}}
      onCloseMany={() => {}}
      onReveal={() => {}}
      agentsTab={o.agentsTab ?? null}
    />
  );
}

function mount(o: Overrides = {}) {
  installAtelierMock({});
  return render(<Strip {...o} />);
}

const tabByKey = (key: string) => document.querySelector<HTMLElement>(`[data-tab-key="${key}"]`)!;
const agents = { label: 'Agents · Home', shortLabel: 'Agents · Home', focused: false, onActivate: () => {}, onClose: () => {} };

describe('TabStrip keyboard', () => {
  it('keeps the tabs\u2019 close buttons out of the tab order, so the strip is one stop', () => {
    mount({ agentsTab: agents });
    const closes = screen.getAllByRole('button', { name: /^Close / });
    expect(closes).toHaveLength(4);
    for (const c of closes) expect(c.tabIndex).toBe(-1);
    // Shift+F10 on a tab still reaches Close tab.
    fireEvent.keyDown(tabByKey('a'), { key: 'F10', shiftKey: true });
    expect(screen.getByRole('menuitem', { name: 'Close tab' })).toBeTruthy();
  });

  it('makes exactly one tab a tab stop: the Focused Tab', () => {
    mount();
    expect(screen.getAllByRole('tab').filter((t) => t.tabIndex === 0).map((t) => t.dataset.tabKey)).toEqual(['a']);
  });

  it('falls back to the first tab when no tab is Focused, so the strip is reachable', () => {
    mount({ activeId: null });
    expect(screen.getAllByRole('tab').filter((t) => t.tabIndex === 0).map((t) => t.dataset.tabKey)).toEqual(['a']);
  });

  it('moves focus with Right, Left, End and Home, without activating a tab', () => {
    const onActivate = vi.fn();
    mount({ onActivate });
    tabByKey('a').focus();
    fireEvent.keyDown(tabByKey('a'), { key: 'ArrowRight' });
    expect(document.activeElement).toBe(tabByKey('b'));
    fireEvent.keyDown(tabByKey('b'), { key: 'End' });
    expect(document.activeElement).toBe(tabByKey('x'));
    fireEvent.keyDown(tabByKey('x'), { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(tabByKey('b'));
    fireEvent.keyDown(tabByKey('b'), { key: 'Home' });
    expect(document.activeElement).toBe(tabByKey('a'));
    expect(onActivate).not.toHaveBeenCalled();
  });

  it('wraps from the last tab to the first and back', () => {
    mount();
    tabByKey('x').focus();
    fireEvent.keyDown(tabByKey('x'), { key: 'ArrowRight' });
    expect(document.activeElement).toBe(tabByKey('a'));
    fireEvent.keyDown(tabByKey('a'), { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(tabByKey('x'));
  });

  it('hands the tab stop to the tab focus rests on, and takes it back when the Focused Tab changes', () => {
    const { rerender } = mount();
    tabByKey('a').focus();
    fireEvent.keyDown(tabByKey('a'), { key: 'ArrowRight' });
    expect(tabByKey('b').tabIndex).toBe(0);
    expect(tabByKey('a').tabIndex).toBe(-1);
    rerender(<Strip activeId="x" />);
    expect(tabByKey('x').tabIndex).toBe(0);
    expect(tabByKey('b').tabIndex).toBe(-1);
  });

  it('leaves a modified arrow to its owner', () => {
    mount();
    tabByKey('a').focus();
    for (const mods of [{ metaKey: true, altKey: true }, { shiftKey: true }, { ctrlKey: true }]) {
      fireEvent.keyDown(tabByKey('a'), { key: 'ArrowRight', ...mods });
      expect(document.activeElement).toBe(tabByKey('a'));
    }
  });

  it('reaches the Agents tab as the last stop and leaves it with Left', () => {
    mount({ agentsTab: agents });
    tabByKey('x').focus();
    fireEvent.keyDown(tabByKey('x'), { key: 'ArrowRight' });
    expect(document.activeElement).toBe(tabByKey('agents'));
    expect(tabByKey('agents').tabIndex).toBe(0);
    fireEvent.keyDown(tabByKey('agents'), { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(tabByKey('x'));
  });

  it('does not hijack an arrow typed on the tab\u2019s own close button', () => {
    mount();
    const close = within(tabByKey('a')).getByRole('button', { name: /^Close/ });
    close.focus();
    fireEvent.keyDown(close, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(close);
  });

  it('draws a focus ring on a tab reached by keyboard', () => {
    mount({ agentsTab: agents });
    for (const key of ['a', 'agents']) expect(tabByKey(key).classList.contains('focus-ring')).toBe(true);
  });
});

describe('TabStrip follows the Focused Tab', () => {
  it('scrolls a tab clear of the pinned right edge, by its measured width', () => {
    const { rerender } = mount();
    const strip = screen.getByRole('tablist', { name: 'Open tabs' });
    let scrollLeft = 200;
    Object.defineProperty(strip, 'scrollLeft', { configurable: true, get: () => scrollLeft, set: (v: number) => { scrollLeft = v; } });
    const rect = (left: number, right: number) => () =>
      ({ left, right, top: 0, bottom: 0, width: right - left, height: 0, x: left, y: 0, toJSON: () => ({}) }) as DOMRect;
    strip.getBoundingClientRect = rect(0, 500);
    const edge = strip.querySelector<HTMLElement>('[data-strip-edge="right"]')!;
    Object.defineProperty(edge, 'offsetWidth', { configurable: true, value: 90 });

    // Under the pinned right edge: right at 480 against a 410 limit.
    tabByKey('x').getBoundingClientRect = rect(300, 480);
    rerender(<Strip activeId="x" />);
    expect(scrollLeft).toBe(270);

    // Clear of it, and left of the strip's edge: scrolls back by the overhang.
    rerender(<Strip activeId="a" />);
    scrollLeft = 200;
    tabByKey('x').getBoundingClientRect = rect(-40, 60);
    rerender(<Strip activeId="x" />);
    expect(scrollLeft).toBe(160);
  });

  it('scrolls a newly Focused Tab into view', () => {
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView');
    const { rerender } = mount();
    scroll.mockClear();
    rerender(<Strip activeId="x" />);
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(scroll.mock.contexts[0]).toBe(tabByKey('x'));
    expect(scroll).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' });
  });

});

describe('TabStrip Connection identity', () => {
  const dotOf = (key: string) => within(tabByKey(key)).getByTestId('tab-conn-dot');

  it('draws no Connection header and no group rule, but keeps one named group per Connection', () => {
    mount();
    expect(screen.queryByRole('button', { name: 'Prod' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Staging' })).toBeNull();
    const prod = screen.getByRole('group', { name: 'Prod' });
    expect(prod.style.borderBottom).toBe('');
    expect(within(prod).getAllByRole('tab')).toHaveLength(2);
    expect(within(screen.getByRole('group', { name: 'Staging' })).getAllByRole('tab')).toHaveLength(1);
  });

  it('puts an 8px dot in the Connection colour on every tab, lightened through the theme token', () => {
    mount();
    for (const [key, colour] of [['a', '#7c6af7'], ['b', '#7c6af7'], ['x', '#1A5068']] as const) {
      const dot = dotOf(key);
      expect(dot.style.width).toBe('8px');
      expect(dot.style.height).toBe('8px');
      expect(dot.getAttribute('aria-hidden')).toBe('true');
      expect(dot.getAttribute('style')).toContain(colour);
      expect(dot.getAttribute('style')).toContain('var(--atelier-conn-lift)');
    }
  });

  it('falls back to the border colour for a tab whose Connection has not resolved', () => {
    mount({ connections: [] });
    const dot = dotOf('a');
    expect(dot.getAttribute('style')).toContain('var(--atelier-border)');
    expect(dot.getAttribute('style')).not.toContain('#7c6af7');
    expect(screen.getAllByRole('group', { name: '(unresolved connection)' }).length).toBeGreaterThan(0);
  });

  it('marks a pinned tab with a pin icon that is not the dot', () => {
    mount({ tabs: [coll('a', 'c1', 'alpha', 0, { pinned: true }), coll('b', 'c1', 'bravo', 1)] });
    const pinned = within(tabByKey('a')).getByLabelText('Pinned');
    expect(pinned.querySelector('svg')).not.toBeNull();
    expect(pinned.textContent).toBe('');
    expect(within(tabByKey('b')).queryByLabelText('Pinned')).toBeNull();
  });

  it('names the Connection after the label only for a clash across Connections, and drops it when one tab closes', () => {
    const clash = [coll('a', 'c1', 'accounts', 0), coll('x', 'c2', 'accounts', 1)];
    const { rerender } = mount({ tabs: clash });
    expect(within(tabByKey('a')).getByTestId('tab-conn-suffix').textContent).toBe(' · Prod');
    expect(within(tabByKey('x')).getByTestId('tab-conn-suffix').textContent).toBe(' · Staging');
    expect(within(tabByKey('a')).getByTestId('tab-conn-suffix').getAttribute('aria-hidden')).toBe('true');
    rerender(<Strip tabs={[clash[0]!]} />);
    expect(within(tabByKey('a')).queryByTestId('tab-conn-suffix')).toBeNull();
  });

  it('draws no Connection suffix while names are unique across Connections', () => {
    mount();
    expect(screen.queryByTestId('tab-conn-suffix')).toBeNull();
  });

  it('carries the Connection, its Family and the namespace in the tab tooltip', () => {
    mount({
      connections: [connectionFixture({ id: 'c1', name: 'Prod', familyName: 'Atlas' }), connections[1]!],
      tabs: [coll('a', 'c1', 'alpha', 0, { dbName: 'shop' } as never), coll('x', 'c2', 'xray', 1, { dbName: 'ops' } as never)],
    });
    expect(tabByKey('a').title).toBe('Prod (Atlas) · shop.alpha');
    expect(tabByKey('x').title).toBe('Staging · ops.xray');
  });

  it('names the Connection\u2019s read-only state on the group and on each tab', () => {
    mount({ connections: [connectionFixture({ id: 'c1', name: 'Prod', readOnly: true })], tabs: [coll('a', 'c1', 'alpha', 0)] });
    expect(within(screen.getByRole('group', { name: 'Prod (read-only)' })).getAllByLabelText('Read-only').length).toBeGreaterThan(0);
  });

  it('draws the active cue as an accent underline on the active tab only, with no fill', () => {
    mount();
    expect(tabByKey('a').style.boxShadow).toBe('inset 0 -2px 0 var(--atelier-accent)');
    expect(tabByKey('a').style.background).toBe('');
    expect(tabByKey('b').style.boxShadow).toBe('');
  });

  it('draws the drag-over cue as a left insertion bar that differs from the active underline', () => {
    const dt = { setData: () => {}, effectAllowed: '' };
    mount();
    fireEvent.dragStart(tabByKey('a'), { dataTransfer: dt });
    fireEvent.dragOver(tabByKey('b'), { dataTransfer: dt });
    const over = tabByKey('b').style.boxShadow;
    expect(over).toBe('inset 2px 0 0 var(--atelier-accent-border)');
    expect(over).not.toBe(tabByKey('a').style.boxShadow);
    expect(tabByKey('a').style.boxShadow).toBe('inset 0 -2px 0 var(--atelier-accent)');
  });
});

describe('TabStrip tab content', () => {
  it('shows no icon on a plain collection, and one on each other kind', () => {
    const tabs: WorkspaceTab[] = [
      coll('a', 'c1', 'plain', 0),
      coll('p', 'c1', 'piped', 1, { state: { ...collectionTabFixture().state, activeView: 'aggregation' } } as never),
      { id: 's', kind: 'script', connectionId: 'c1', position: 2, pinned: false, state: { title: 'Script 1' } } as unknown as WorkspaceTab,
      { id: 'v', kind: 'server', connectionId: 'c1', position: 3, pinned: false, dbName: '', collection: '', state: {} } as unknown as WorkspaceTab,
      coll('w', 'c1', 'vue', 4),
    ];
    mount({ tabs, activeId: 'a' });
    const hasIcon = (key: string) => within(tabByKey(key)).queryByTestId('tab-kind-icon') !== null;
    expect([hasIcon('a'), hasIcon('p'), hasIcon('s'), hasIcon('v'), hasIcon('w')]).toEqual([false, true, true, true, false]);
  });

  it('gives a view its own glyph', () => {
    installAtelierMock({});
    render(<Strip tabs={[coll('a', 'c1', 'plain', 0), coll('w', 'c1', 'vue', 1)]} isView={(t) => t.id === 'w'} />);
    expect(within(tabByKey('w')).getByTestId('tab-kind-icon')).toBeTruthy();
    expect(within(tabByKey('a')).queryByTestId('tab-kind-icon')).toBeNull();
  });

  it('shows the database as a quiet suffix only for a clash inside one Connection', () => {
    mount({
      tabs: [
        coll('a', 'c1', 'orders', 0, { dbName: 'shop' } as never),
        coll('b', 'c1', 'orders', 1, { dbName: 'archive' } as never),
        coll('x', 'c2', 'orders', 2, { dbName: 'shop' } as never),
      ],
    });
    expect(within(tabByKey('a')).getByTestId('tab-db-suffix').textContent).toBe('shop');
    expect(within(tabByKey('b')).getByTestId('tab-db-suffix').textContent).toBe('archive');
    expect(within(tabByKey('x')).queryByTestId('tab-db-suffix')).toBeNull();
    // The accessible name keeps the qualified form.
    expect(tabByKey('a').getAttribute('aria-label')).toBe('shop.orders — Prod');
    expect(tabByKey('x').getAttribute('aria-label')).toBe('orders — Staging');
  });

  it('cuts a long name in the middle, and keeps the whole name in the title and the accessible name', () => {
    const long = 'audit_events_2026_partitioned_by_day';
    mount({ tabs: [coll('a', 'c1', long, 0)] });
    const tab = tabByKey('a');
    expect(within(tab).getByText('audit_events…oned_by_day')).toBeTruthy();
    expect(tab.getAttribute('aria-label')).toBe(`${long} — Prod`);
    expect(tab.title).toContain(long);
  });

  it('caps an inactive tab at 200px and the active one at 240px', () => {
    mount();
    expect(tabByKey('a').style.maxWidth).toBe('240px');
    expect(tabByKey('b').style.maxWidth).toBe('200px');
  });

  it('sets the text at 13px, weight 500 and 600 when active', () => {
    mount();
    expect(tabByKey('b').style.fontSize).toBe('var(--atelier-fs-md)');
    expect(tabByKey('b').style.fontWeight).toBe('500');
    expect(tabByKey('a').style.fontWeight).toBe('600');
  });

  it('marks unsaved pipeline changes with an amber dot inside the close button, which stays named and reachable', () => {
    const dirty = coll('a', 'c1', 'alpha', 0, {
      state: { ...collectionTabFixture().state, aggregation: { dirty: true } },
    } as never);
    const onClose = vi.fn();
    mount({ tabs: [dirty, coll('b', 'c1', 'bravo', 1)], onClose });
    const close = within(tabByKey('a')).getByRole('button', { name: 'Close alpha' });
    expect(close.querySelector('.atelier-tab-dot')).not.toBeNull();
    expect(close.querySelector('.atelier-tab-x')).not.toBeNull();
    expect(tabByKey('a').classList.contains('atelier-tab-unsaved')).toBe(true);
    expect(tabByKey('a').getAttribute('aria-label')).toBe('alpha — Prod (unsaved changes)');
    // A clean tab has neither.
    expect(within(tabByKey('b')).getByRole('button', { name: 'Close bravo' }).querySelector('.atelier-tab-dot')).toBeNull();
    expect(tabByKey('b').getAttribute('aria-label')).toBe('bravo — Prod');
    fireEvent.click(close);
    expect(onClose).toHaveBeenCalledWith('a');
  });

  it('draws the Agent tag while the tab state carries the mark, and drops it once the state no longer does', () => {
    const seeded = coll('a', 'c1', 'alpha', 0, {
      state: { ...collectionTabFixture().state, agentSeeded: true },
    } as never);
    const { rerender } = mount({ tabs: [seeded, coll('b', 'c1', 'bravo', 1)] });
    expect(within(tabByKey('a')).getByTestId('tab-agent-tag').textContent).toBe('Agent');
    expect(within(tabByKey('b')).queryByTestId('tab-agent-tag')).toBeNull();
    expect(tabByKey('a').getAttribute('aria-label')).toBe('alpha — Prod (from an Agent)');
    rerender(<Strip tabs={[coll('a', 'c1', 'alpha', 0), coll('b', 'c1', 'bravo', 1)]} />);
    expect(within(tabByKey('a')).queryByTestId('tab-agent-tag')).toBeNull();
  });

  it('tags a seeded pipeline the same way', () => {
    const seeded = coll('a', 'c1', 'alpha', 0, {
      state: { ...collectionTabFixture().state, aggregation: { agentSeeded: true } },
    } as never);
    mount({ tabs: [seeded] });
    expect(within(tabByKey('a')).getByTestId('tab-agent-tag')).toBeTruthy();
  });

  it('shows Dormant as the unplugged glyph and a text colour, not a faded tab', () => {
    mount({ connections: [connectionFixture({ id: 'c1', name: 'Prod', status: 'disconnected' })], tabs: [coll('a', 'c1', 'alpha', 0), coll('b', 'c1', 'bravo', 1)] });
    const tab = tabByKey('b');
    expect(tab.dataset.dormant).toBe('true');
    expect(within(tab).getByTestId('tab-kind-icon')).toBeTruthy();
    expect(tab.style.opacity).toBe('1');
    expect(tab.style.color).toBe('var(--atelier-text-ghost)');
  });

  it('keeps the italic label for the preview tab', () => {
    installAtelierMock({});
    render(<Strip tabs={[coll('a', 'c1', 'alpha', 0)]} previewId="a" />);
    expect(within(tabByKey('a')).getByText('alpha').style.fontStyle).toBe('italic');
  });
});

describe('TabStrip Agents tab', () => {
  it('is the last tab, neutral: the plug, no Connection dot or colour, no group', () => {
    mount({ agentsTab: { ...agents, needsYou: 2 } });
    const tab = tabByKey('agents');
    expect(screen.getAllByRole('tab').at(-1)).toBe(tab);
    expect(tab.closest('[role="group"]')).toBeNull();
    expect(within(tab).queryByTestId('tab-conn-dot')).toBeNull();
    expect(tab.getAttribute('style')).not.toContain('color-mix');
    expect(tab.style.borderLeft).toBe('');
    expect(tab.style.borderBottom).toBe('');
  });

  it('wears the same accent underline as any tab while it is the Focused Tab', () => {
    const { rerender } = mount({ agentsTab: { ...agents, focused: true } });
    expect(tabByKey('agents').style.boxShadow).toBe('inset 0 -2px 0 var(--atelier-accent)');
    expect(tabByKey('agents').style.background).toBe('');
    rerender(<Strip agentsTab={{ ...agents, focused: false }} />);
    expect(tabByKey('agents').style.boxShadow).toBe('');
  });

  it('shows the short label and keeps the full one as its accessible name', () => {
    mount({ agentsTab: { ...agents, label: 'Agents · laptop-claude · shop-api', shortLabel: 'Agents · laptop-claude' } });
    const tab = tabByKey('agents');
    expect(within(tab).getByText('Agents · laptop-claude')).toBeTruthy();
    expect(tab.textContent).not.toContain('shop-api');
    expect(tab.getAttribute('aria-label')).toBe('Agents · laptop-claude · shop-api');
    expect(tab.getAttribute('aria-label')!.startsWith(tab.textContent!)).toBe(true);
    expect(tab.hasAttribute('title')).toBe(false);
  });

  it('shows the Needs you count, named for a screen reader, and nothing at zero', () => {
    const { rerender } = mount({ agentsTab: { ...agents, needsYou: 2 } });
    expect(within(tabByKey('agents')).getByTestId('agents-tab-needs-you').textContent).toBe('2');
    expect(tabByKey('agents').getAttribute('aria-label')).toBe('Agents · Home, 2 Agent requests');
    rerender(<Strip agentsTab={{ ...agents, needsYou: 0 }} />);
    expect(within(tabByKey('agents')).queryByTestId('agents-tab-needs-you')).toBeNull();
    expect(tabByKey('agents').getAttribute('aria-label')).toBe('Agents · Home');
  });

  it('closes from its own button', () => {
    const onClose = vi.fn();
    mount({ agentsTab: { ...agents, onClose } });
    fireEvent.click(within(tabByKey('agents')).getByRole('button', { name: 'Close Agents tab' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('TabStrip tab list', () => {
  const openList = () => fireEvent.click(screen.getByRole('button', { name: /open the tab list/ }));

  it('names the count and lists every tab grouped by Connection, the Agents tab last', async () => {
    mount({ agentsTab: agents });
    expect(screen.getByRole('button', { name: '4 tabs, open the tab list' })).toBeTruthy();
    openList();
    const items = (await screen.findAllByRole('menuitem')).map((i) => i.textContent);
    expect(items).toEqual(['alpha', 'bravo', 'xray', 'Agents · Home']);
    expect((await screen.findAllByText(/^(Prod|Staging|Agents)$/)).map((n) => n.textContent)).toEqual(
      expect.arrayContaining(['Prod', 'Staging', 'Agents']),
    );
  });

  it('lists a tab of another Connection, and choosing it makes it the Focused Tab', async () => {
    const onActivate = vi.fn();
    mount({ onActivate });
    openList();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'xray' }));
    expect(onActivate).toHaveBeenCalledWith('x');
  });

  it('marks the Focused Tab in the list and picks the Agents tab by its own callback', async () => {
    const onActivate = vi.fn();
    mount({ agentsTab: { ...agents, onActivate } });
    openList();
    expect((await screen.findByRole('menuitem', { name: 'alpha' })).getAttribute('aria-current')).toBe('true');
    expect(screen.getByRole('menuitem', { name: 'bravo' }).getAttribute('aria-current')).toBeNull();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Agents · Home' }));
    expect(onActivate).toHaveBeenCalledTimes(1);
  });

  it('is not drawn with nothing to list', () => {
    mount({ tabs: [] });
    expect(screen.queryByRole('button', { name: /open the tab list/ })).toBeNull();
  });
});
