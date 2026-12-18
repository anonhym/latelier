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
  onActivate?: (id: string) => void;
  onClose?: (id: string) => void;
}

function Strip(o: Overrides) {
  return (
    <TabStrip
      tabs={o.tabs ?? baseTabs()}
      connections={o.connections ?? connections}
      activeId={o.activeId === undefined ? 'a' : o.activeId}
      previewId={null}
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
const agents = { label: 'Agents · Home', focused: false, onActivate: () => {}, onClose: () => {} };

describe('TabStrip keyboard', () => {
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
  it('scrolls a newly Focused Tab into view', () => {
    const scroll = vi.spyOn(Element.prototype, 'scrollIntoView');
    const { rerender } = mount();
    scroll.mockClear();
    rerender(<Strip activeId="x" />);
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(scroll.mock.contexts[0]).toBe(tabByKey('x'));
    expect(scroll).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' });
  });

  it('opens a collapsed group when the Focused Tab lands in it', () => {
    const { rerender } = mount();
    fireEvent.click(screen.getByRole('button', { name: 'Staging' }));
    expect(document.querySelector('[data-tab-key="x"]')).toBeNull();
    rerender(<Strip activeId="x" />);
    expect(tabByKey('x')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Staging' }).getAttribute('aria-expanded')).toBe('true');
  });

  it('does not reopen a group the user collapses while it holds the Focused Tab', () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Prod' }));
    expect(document.querySelector('[data-tab-key="a"]')).toBeNull();
  });
});
