// The window's drag regions (W01 §16.7): the navigator's top row, the strip
// header and the welcome bar each drag the window; every control in them, and
// the tablist, opts out. Electron counts a child of a drag box as draggable
// unless the child (or an ancestor between them) says no-drag, so each control
// is checked by the nearest region set on it or above it.
import { describe, it, expect, vi, afterEach } from 'vitest';
import React from 'react';
import { fireEvent, render, screen, within } from '../helpers/render';
import { TitleBar } from '../../src/pages/Workspace/TitleBar';
import { NavTopRow, SidebarToggle, TrafficLightInset } from '../../src/pages/Workspace/NavTopRow';
import { StripHeader, type StripControlsProps } from '../../src/pages/Workspace/StripControls';
import { TabStrip } from '../../src/pages/Workspace/TabStrip';
import { collectionTabFixture, connectionFixture } from '../helpers/atelierMock';
import type { WorkspaceTab } from '@shared/types';

const setPlatform = (platform: string | null) => {
  const w = window as unknown as { __atelierEnv__?: unknown };
  if (platform === null) delete w.__atelierEnv__;
  else w.__atelierEnv__ = { platform };
};

afterEach(() => {
  vi.restoreAllMocks();
  setPlatform(null);
});

const ownRegion = (el: HTMLElement) => (el.style as unknown as Record<string, string>).WebkitAppRegion || null;
/** The region Electron applies to `el`: the nearest one set on it or an ancestor. */
const region = (el: HTMLElement): string | null => {
  for (let at: HTMLElement | null = el; at; at = at.parentElement) {
    const r = ownRegion(at);
    if (r) return r;
  }
  return null;
};

const connections = [connectionFixture({ id: 'c1', name: 'Prod' })];
const tabs = [collectionTabFixture({ id: 'a', connectionId: 'c1', collection: 'alpha', position: 0 } as never) as WorkspaceTab];

const controls: StripControlsProps = {
  tabs,
  connections,
  activeId: 'a',
  agentsTab: null,
  onActivate: () => {},
  onOpenCollectionPicker: () => {},
  onOpenNewScript: () => {},
  onNewAggregation: () => {},
  onOpenPalette: () => {},
  shellOpen: false,
  shellAvailable: true,
  onToggleShell: () => {},
  onOpenSettings: () => {},
  builderOpen: false,
  builderAvailable: true,
  onToggleBuilder: () => {},
};

function Header({ lead = null, ...over }: Partial<StripControlsProps> & { lead?: React.ReactNode }) {
  return (
    <StripHeader lead={lead} controls={{ ...controls, ...over }}>
      <TabStrip
        tabs={tabs}
        connections={connections}
        activeId="a"
        previewId={null}
        onKeep={() => {}}
        onActivate={() => {}}
        onClose={() => {}}
        onReorder={() => {}}
        canReopen={false}
        onReopen={() => {}}
        onTogglePin={() => {}}
        onCloseMany={() => {}}
        onReveal={() => {}}
      />
    </StripHeader>
  );
}

describe('the navigator top row', () => {
  const mount = () =>
    render(
      <NavTopRow
        toggle={<SidebarToggle sidebarCollapsed={false} onToggle={() => {}} />}
        mode="databases"
        onMode={() => {}}
        needsYou={0}
      />,
    );

  it('drags the window from the row, the traffic-light inset and the spacer', () => {
    mount();
    expect(ownRegion(screen.getByTestId('nav-top-row'))).toBe('drag');
    expect(region(screen.getByTestId('traffic-light-inset'))).toBe('drag');
    expect(ownRegion(screen.getByTestId('nav-drag-spacer'))).toBe('drag');
  });

  it('opts the sidebar toggle and both mode tabs out of the drag', () => {
    mount();
    const toggle = screen.getByRole('button', { name: 'Toggle sidebar' });
    expect(region(toggle)).toBe('no-drag');
    const modes = screen.getByRole('tablist', { name: 'Sidebar mode' });
    expect(region(modes)).toBe('no-drag');
    for (const tab of within(modes).getAllByRole('tab')) expect(region(tab)).toBe('no-drag');
  });

  it('puts the toggle on the left and the mode switch on the right', () => {
    mount();
    const row = screen.getByTestId('nav-top-row');
    const toggle = screen.getByRole('button', { name: 'Toggle sidebar' });
    const modes = screen.getByRole('tablist', { name: 'Sidebar mode' });
    expect(toggle.compareDocumentPosition(modes) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(row.style.height).toBe('44px');
  });

  it('the sidebar toggle reports its state and calls back', () => {
    const onToggle = vi.fn();
    const { rerender } = render(<SidebarToggle sidebarCollapsed onToggle={onToggle} />);
    const toggle = screen.getByRole('button', { name: 'Toggle sidebar' });
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(toggle);
    expect(onToggle).toHaveBeenCalledOnce();
    rerender(<SidebarToggle sidebarCollapsed={false} onToggle={onToggle} />);
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
  });
});

describe('the strip header', () => {
  it('drags the window from the row and its spacer', () => {
    render(<Header />);
    expect(ownRegion(screen.getByTestId('strip-header'))).toBe('drag');
    expect(ownRegion(screen.getByTestId('strip-drag-spacer'))).toBe('drag');
    expect(screen.getByTestId('strip-header').style.height).toBe('44px');
  });

  it('opts the tablist, the right cluster and every button out of the drag', () => {
    render(<Header lead={<SidebarToggle sidebarCollapsed onToggle={() => {}} />} />);
    expect(ownRegion(screen.getByRole('tablist', { name: 'Open tabs' }))).toBe('no-drag');
    expect(ownRegion(screen.getByTestId('strip-controls'))).toBe('no-drag');
    const buttons = screen.getAllByRole('button');
    for (const name of ['Toggle sidebar', 'New tab', 'Search collections and actions', 'Console', 'Open settings']) {
      expect(buttons.some((b) => b.getAttribute('aria-label') === name || b.textContent === name)).toBe(true);
    }
    for (const b of buttons) expect(region(b)).toBe('no-drag');
  });

  it('puts no drag region inside the tablist', () => {
    render(<Header />);
    const strip = screen.getByRole('tablist', { name: 'Open tabs' });
    const inside = Array.from(strip.querySelectorAll<HTMLElement>('*')).filter((el) => ownRegion(el) === 'drag');
    expect(inside).toEqual([]);
  });

  it('orders the row lead, tablist, spacer, then the controls', () => {
    render(<Header lead={<SidebarToggle sidebarCollapsed onToggle={() => {}} />} />);
    const row = screen.getByTestId('strip-header');
    const kids = Array.from(row.children) as HTMLElement[];
    expect(within(kids[0]!).getByRole('button', { name: 'Toggle sidebar' })).toBeTruthy();
    expect(kids[1]!.getAttribute('role')).toBe('tablist');
    expect(kids[2]!.dataset.testid).toBe('strip-drag-spacer');
    expect(kids[3]!.dataset.testid).toBe('strip-controls');
  });

  it('the Console button toggles the shell and is disabled with no Connection', () => {
    const onToggleShell = vi.fn();
    const { rerender } = render(<Header shellOpen onToggleShell={onToggleShell} />);
    const consoleButton = screen.getByRole('button', { name: 'Console' });
    expect(consoleButton.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(consoleButton);
    expect(onToggleShell).toHaveBeenCalledOnce();
    rerender(<Header shellAvailable={false} onToggleShell={onToggleShell} />);
    expect((screen.getByRole('button', { name: 'Console' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('the Query Builder toggle is last in the strip, after Settings: the panel it opens is on that side', () => {
    const onToggleBuilder = vi.fn();
    render(<Header builderOpen onToggleBuilder={onToggleBuilder} />);
    const toggle = screen.getByRole('button', { name: /^Toggle Query Builder \(.+\)$/ });
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    const inCluster = within(screen.getByTestId('strip-controls')).getAllByRole('button');
    expect(inCluster[inCluster.length - 1]).toBe(toggle);
    expect(inCluster[inCluster.length - 2]).toBe(screen.getByRole('button', { name: 'Open settings' }));
    fireEvent.click(toggle);
    expect(onToggleBuilder).toHaveBeenCalledOnce();
  });

  it('the Query Builder toggle is disabled with no collection on Documents', () => {
    const onToggleBuilder = vi.fn();
    render(<Header builderAvailable={false} onToggleBuilder={onToggleBuilder} />);
    const toggle = screen.getByRole('button', { name: /^Toggle Query Builder/ }) as HTMLButtonElement;
    expect(toggle.disabled).toBe(true);
    fireEvent.click(toggle);
    expect(onToggleBuilder).not.toHaveBeenCalled();
  });

  it('carries no location breadcrumb and no theme toggle', () => {
    render(<Header />);
    expect(screen.queryByRole('navigation', { name: 'Location' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Switch to (dark|light) theme/ })).toBeNull();
  });
});

describe('the traffic-light inset', () => {
  const insetWidth = () => screen.getByTestId('traffic-light-inset').style.width;

  it('is 70px on macOS in the navigator row, the strip lead and the welcome bar', () => {
    setPlatform('darwin');
    const { unmount } = render(
      <NavTopRow toggle={<SidebarToggle sidebarCollapsed={false} onToggle={() => {}} />} mode="databases" onMode={() => {}} needsYou={0} />,
    );
    expect(insetWidth()).toBe('70px');
    unmount();
    const strip = render(<Header lead={<TrafficLightInset />} />);
    expect(insetWidth()).toBe('70px');
    strip.unmount();
    render(<TitleBar onOpenSettings={() => {}} onOpenPalette={() => {}} />);
    expect(insetWidth()).toBe('70px');
  });

  it('is a 10px pad off macOS', () => {
    setPlatform('win32');
    const { unmount } = render(
      <NavTopRow toggle={<SidebarToggle sidebarCollapsed={false} onToggle={() => {}} />} mode="databases" onMode={() => {}} needsYou={0} />,
    );
    expect(insetWidth()).toBe('10px');
    unmount();
    const strip = render(<Header lead={<TrafficLightInset />} />);
    expect(insetWidth()).toBe('10px');
    strip.unmount();
    render(<TitleBar onOpenSettings={() => {}} onOpenPalette={() => {}} />);
    expect(insetWidth()).toBe('10px');
  });

  it('is a 10px pad when the platform is unknown', () => {
    render(<TitleBar onOpenSettings={() => {}} onOpenPalette={() => {}} />);
    expect(insetWidth()).toBe('10px');
  });
});

describe('the welcome bar', () => {
  it('drags the window from the row; search and Settings opt out', () => {
    render(<TitleBar onOpenSettings={() => {}} onOpenPalette={() => {}} />);
    const field = screen.getByRole('button', { name: 'Search collections and actions' });
    expect(region(field)).toBe('no-drag');
    expect(ownRegion(field.parentElement as HTMLElement)).toBe('drag');
    expect(region(screen.getByRole('button', { name: 'Open settings' }))).toBe('no-drag');
    expect(region(screen.getByTestId('traffic-light-inset'))).toBe('drag');
  });

  it('has nothing that acts on a workbench', () => {
    render(<TitleBar onOpenSettings={() => {}} onOpenPalette={() => {}} />);
    for (const name of [/^Toggle sidebar$/, /^Console$/, /^Toggle Query Builder/, /^New tab$/]) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
  });

  it('the search field opens the palette and keeps its hint anchor', () => {
    const onOpenPalette = vi.fn();
    render(<TitleBar onOpenSettings={() => {}} onOpenPalette={onOpenPalette} />);
    const field = screen.getByRole('button', { name: 'Search collections and actions' });
    expect(field.getAttribute('data-hint-anchor')).toBe('palette.discover');
    fireEvent.click(field);
    expect(onOpenPalette).toHaveBeenCalledOnce();
  });
});
