// The strip's right-hand controls (W01 §16.7): `+ ▾`, the tab list, the search
// field and its fold to an icon, Console, Settings and the Query Builder toggle.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, fireEvent, render, screen } from '../helpers/render';
import { StripHeader, type StripControlsProps } from '../../src/pages/Workspace/StripControls';
import { collectionTabFixture, connectionFixture } from '../helpers/atelierMock';
import type { ConnectionSummary, WorkspaceTab } from '@shared/types';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const connections: ConnectionSummary[] = [
  connectionFixture({ id: 'c1', name: 'Prod', color: '#7c6af7' }),
  connectionFixture({ id: 'c2', name: 'Staging', color: '#1A5068' }),
];
const coll = (id: string, connectionId: string, collection: string, position: number) =>
  collectionTabFixture({ id, connectionId, collection, position } as never) as WorkspaceTab;
const baseTabs = (): WorkspaceTab[] => [coll('a', 'c1', 'alpha', 0), coll('b', 'c1', 'bravo', 1), coll('x', 'c2', 'xray', 2)];
const agents = { label: 'Agents · Home', shortLabel: 'Agents · Home', focused: false, onActivate: () => {}, onClose: () => {} };

function Header(over: Partial<StripControlsProps>) {
  const controls: StripControlsProps = {
    tabs: baseTabs(),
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
    ...over,
  };
  return (
    <StripHeader lead={null} controls={controls}>
      <div role="tablist" aria-label="Open tabs" />
    </StripHeader>
  );
}

describe('the tab list', () => {
  const openList = () => fireEvent.click(screen.getByRole('button', { name: /open the tab list/ }));

  it('names the count and lists every tab grouped by Connection, the Agents tab last', async () => {
    render(<Header agentsTab={agents} />);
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
    render(<Header onActivate={onActivate} />);
    openList();
    fireEvent.click(await screen.findByRole('menuitem', { name: 'xray' }));
    expect(onActivate).toHaveBeenCalledWith('x');
  });

  it('marks the Focused Tab in the list and picks the Agents tab by its own callback', async () => {
    const onActivate = vi.fn();
    render(<Header agentsTab={{ ...agents, onActivate }} />);
    openList();
    expect((await screen.findByRole('menuitem', { name: 'alpha' })).getAttribute('aria-current')).toBe('true');
    expect(screen.getByRole('menuitem', { name: 'bravo' }).getAttribute('aria-current')).toBeNull();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Agents · Home' }));
    expect(onActivate).toHaveBeenCalledTimes(1);
  });

  it('is not drawn with nothing to list', () => {
    render(<Header tabs={[]} />);
    expect(screen.queryByRole('button', { name: /open the tab list/ })).toBeNull();
  });
});

describe('`+ ▾`', () => {
  it('offers Open collection, New script and New aggregation on the Focused collection', async () => {
    const onNewAggregation = vi.fn();
    render(<Header onNewAggregation={onNewAggregation} />);
    fireEvent.click(screen.getByRole('button', { name: 'New tab' }));
    expect(await screen.findByRole('menuitem', { name: /Open collection…/ })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: 'New script' })).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: 'New aggregation on alpha' }));
    expect(onNewAggregation).toHaveBeenCalledWith('a');
  });

  it('disables New aggregation without a collection tab in front', async () => {
    render(<Header activeId={null} />);
    fireEvent.click(screen.getByRole('button', { name: 'New tab' }));
    expect((await screen.findByRole('menuitem', { name: 'New aggregation' })).hasAttribute('data-disabled')).toBe(true);
  });
});

describe('the search field folds to an icon', () => {
  /** Captures every ResizeObserver callback and sizes the strip header's row. */
  const stubLayout = () => {
    const observers: Array<() => void> = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: (entries: ResizeObserverEntry[]) => void) {
          observers.push(() => cb([]));
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    let rowWidth = 1200;
    const native = Element.prototype.getBoundingClientRect;
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this instanceof HTMLElement && this.dataset.testid === 'strip-header') return new DOMRect(0, 0, rowWidth, 44);
      return native.call(this);
    });
    return (w: number) => {
      rowWidth = w;
      act(() => observers.forEach((fire) => fire()));
    };
  };
  const field = () => screen.getByRole('button', { name: 'Search collections and actions' });

  it('shows the full field while there is room, and the magnifier alone once the tablist would drop under 240px', () => {
    const resize = stubLayout();
    render(<Header />);
    expect(field().textContent).toContain('Search collections and actions');
    resize(230);
    expect(field().textContent).not.toContain('Search collections and actions');
    // Still the palette's trigger, by the same name and hint anchor.
    expect(field().getAttribute('data-hint-anchor')).toBe('palette.discover');
    resize(900);
    expect(field().textContent).toContain('Search collections and actions');
  });

  it('opens the palette while folded', () => {
    const resize = stubLayout();
    const onOpenPalette = vi.fn();
    render(<Header onOpenPalette={onOpenPalette} />);
    resize(200);
    fireEvent.click(field());
    expect(onOpenPalette).toHaveBeenCalledOnce();
  });

  it('keeps the full field when the row has not been laid out', () => {
    render(<Header />);
    expect(field().textContent).toContain('Search collections and actions');
  });
});
