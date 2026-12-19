import React from 'react';
import { ActionIcon, Button, Menu, Tooltip, UnstyledButton } from '@mantine/core';
import type { ConnectionSummary, WorkspaceTab } from '@shared/types';
import { themeVars } from '../../theme/themeVars';
import { I } from '../../icons';
import { formatShortcut } from '../../commands/shortcutLabel';
import { isMacRenderer } from '../../utils/platform';
import { TabListMenu } from './TabListMenu';
import { overflowGroups } from './tabOverflowList';
import { groupTabsByConnection } from './tabGroups';
import { tabLabel } from './tabActions';
import { DRAG, NO_DRAG, TOP_ROW_HEIGHT } from './appRegion';
import type { AgentsTabProps } from './TabStrip';

const SEARCH_LABEL = 'Search collections and actions';
/** The strip's search field at full size, and the icon it folds to. */
const SEARCH_FULL_WIDTH = 200;
const SEARCH_ICON_WIDTH = 28;
/** Below this much room for the tablist, the search field folds to its icon. */
const MIN_TABLIST_ROOM = 240;

/**
 * The palette's trigger, drawn as an input: a magnifier, the placeholder and a
 * `⌘K` key cap. It takes no text. `compact` folds it to the magnifier alone,
 * with the shortcut in its tooltip; its name never changes.
 */
export function SearchField({
  onOpenPalette,
  width,
  compact = false,
}: {
  onOpenPalette: () => void;
  width: number;
  compact?: boolean;
}) {
  const T = themeVars;
  const shortcut = formatShortcut('⌘K', isMacRenderer());
  if (compact) {
    return (
      <Tooltip label={`${SEARCH_LABEL} (${shortcut})`} withArrow>
        <ActionIcon
          variant="default"
          size={SEARCH_ICON_WIDTH}
          onClick={onOpenPalette}
          data-hint-anchor="palette.discover"
          aria-label={SEARCH_LABEL}
          style={NO_DRAG}
        >
          {I.search}
        </ActionIcon>
      </Tooltip>
    );
  }
  return (
    <UnstyledButton
      onClick={onOpenPalette}
      data-hint-anchor="palette.discover"
      aria-label={SEARCH_LABEL}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: T.gapSm,
        width,
        minWidth: 120,
        flexShrink: 1,
        height: 26,
        padding: '0 8px',
        border: `1px solid ${T.borderMed}`,
        borderRadius: 6,
        background: T.bg,
        color: T.textMuted,
        fontSize: T.fsSm,
        ...NO_DRAG,
      }}
    >
      <span aria-hidden style={{ display: 'flex' }}>{I.search}</span>
      <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {SEARCH_LABEL}
      </span>
      <kbd
        aria-hidden
        style={{
          fontFamily: 'inherit',
          fontSize: T.fsXs,
          padding: '0 5px',
          border: `1px solid ${T.borderMed}`,
          borderRadius: 4,
          whiteSpace: 'nowrap',
        }}
      >
        {shortcut}
      </kbd>
    </UnstyledButton>
  );
}

export interface StripControlsProps {
  tabs: WorkspaceTab[];
  connections: ConnectionSummary[];
  /** The Focused stored tab; null while the Agents tab is in front. */
  activeId: string | null;
  agentsTab: AgentsTabProps | null;
  onActivate: (id: string) => void;
  /** `+ ▾` → Open collection…: the §8 picker. */
  onOpenCollectionPicker: () => void;
  onOpenNewScript: () => void;
  /** `+ ▾` → New aggregation on the Focused Tab's collection. */
  onNewAggregation: (tabId: string) => void;
  onOpenPalette: () => void;
  shellOpen: boolean;
  shellAvailable: boolean;
  onToggleShell: () => void;
  onOpenSettings: () => void;
  /** Whether the Inspector (the Query Builder's panel) is on screen. */
  builderOpen: boolean;
  /** A collection tab on Documents: otherwise there is no panel to toggle. */
  builderAvailable: boolean;
  onToggleBuilder: () => void;
}

/**
 * The strip's right-hand cluster (W01 §16.7): `+ ▾`, the tab list, search,
 * Console, Settings and the Query Builder toggle. Every control opts out of
 * the window drag; the cluster is not flexible, so the strip's spacer is what
 * stays draggable.
 */
export function StripControls({
  tabs,
  connections,
  activeId,
  agentsTab,
  onActivate,
  onOpenCollectionPicker,
  onOpenNewScript,
  onNewAggregation,
  onOpenPalette,
  compactSearch,
  shellOpen,
  shellAvailable,
  onToggleShell,
  onOpenSettings,
  builderOpen,
  builderAvailable,
  onToggleBuilder,
}: StripControlsProps & { compactSearch: boolean }) {
  const T = themeVars;
  const mac = isMacRenderer();
  const activeTab = tabs.find((t) => t.id === activeId);
  const activeCollectionTab = activeTab?.kind === 'collection' ? activeTab : null;
  const listGroups = React.useMemo(
    () =>
      overflowGroups(
        groupTabsByConnection(tabs).map((group) => ({
          ...group,
          connection: connections.find((c) => c.id === group.connectionId) ?? null,
        })),
        (t) => tabLabel(t, tabs),
      ),
    [tabs, connections],
  );
  const builderShortcut = formatShortcut('⌘⇧B', mac);
  const builderTooltip = builderAvailable
    ? `Toggle Query Builder (${builderShortcut})`
    : "Open a collection's Documents view to use the Query Builder";
  const shellTooltip = shellAvailable
    ? 'Interactive shell for the focused connection (⌃`)'
    : 'Open a connection to use the Console';
  return (
    <>
      <Menu position="bottom-start">
        <Menu.Target>
          <UnstyledButton
            aria-label="New tab"
            className="focus-ring"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: themeVars.gapXs,
              height: 26,
              padding: '0 6px',
              color: T.textMuted,
              fontSize: T.fsSm,
              flexShrink: 0,
              ...NO_DRAG,
            }}
          >
            <span aria-hidden style={{ display: 'flex' }}>{I.plus}</span>
            <span aria-hidden style={{ display: 'flex' }}>{I.chevD}</span>
          </UnstyledButton>
        </Menu.Target>
        <Menu.Dropdown>
          <Menu.Item
            onClick={onOpenCollectionPicker}
            rightSection={<span style={{ color: T.textMuted }}>{formatShortcut('⌘T', mac)}</span>}
          >
            Open collection…
          </Menu.Item>
          <Menu.Item onClick={onOpenNewScript}>New script</Menu.Item>
          <Menu.Item
            disabled={!activeCollectionTab}
            onClick={() => activeCollectionTab && onNewAggregation(activeCollectionTab.id)}
          >
            {activeCollectionTab ? `New aggregation on ${activeCollectionTab.collection}` : 'New aggregation'}
          </Menu.Item>
        </Menu.Dropdown>
      </Menu>
      <span style={{ display: 'flex', flexShrink: 0, ...NO_DRAG }}>
        <TabListMenu
          groups={listGroups}
          focusedId={activeId}
          agents={agentsTab ? { label: agentsTab.label, focused: agentsTab.focused, onActivate: agentsTab.onActivate } : null}
          onActivate={onActivate}
        />
      </span>
      <SearchField onOpenPalette={onOpenPalette} width={SEARCH_FULL_WIDTH} compact={compactSearch} />
      <Tooltip label={shellTooltip} withArrow>
        <Button
          variant={shellOpen ? 'light' : 'default'}
          color={shellOpen ? 'violet' : 'gray'}
          size="compact-xs"
          onClick={onToggleShell}
          disabled={!shellAvailable}
          aria-pressed={shellOpen}
          leftSection={I.terminal}
          style={{ flexShrink: 0, ...NO_DRAG }}
        >
          Console
        </Button>
      </Tooltip>
      <Tooltip label="Settings" withArrow>
        <ActionIcon variant="default" size="md" onClick={onOpenSettings} aria-label="Open settings" style={NO_DRAG}>
          {I.gear}
        </ActionIcon>
      </Tooltip>
      {/* The sidebar toggle's twin, at the window's right edge: the panel it opens sits on that side. */}
      <Tooltip label={builderTooltip} withArrow>
        <ActionIcon
          variant="subtle"
          color="gray"
          size="md"
          onClick={onToggleBuilder}
          disabled={!builderAvailable}
          aria-label={`Toggle Query Builder (${builderShortcut})`}
          aria-pressed={builderOpen}
          style={NO_DRAG}
        >
          {I.inspector}
        </ActionIcon>
      </Tooltip>
    </>
  );
}

/**
 * The window's top header to the right of the navigator (W01 §16.7): an
 * optional lead (the traffic-light inset and the sidebar toggle while the
 * sidebar is collapsed), the tablist, a drag spacer and the controls. The row
 * is the drag area; the tablist and every control opt out.
 *
 * The search field folds to its icon when the tablist would get less than
 * 240px. The room is counted with the field at full size, whatever it shows
 * now, so folding it (which widens the tablist) cannot unfold it again.
 */
export function StripHeader({
  lead,
  children,
  controls,
}: {
  lead: React.ReactNode;
  /** The tablist. */
  children: React.ReactNode;
  controls: StripControlsProps;
}) {
  const T = themeVars;
  const rowRef = React.useRef<HTMLDivElement>(null);
  const leadRef = React.useRef<HTMLDivElement>(null);
  const clusterRef = React.useRef<HTMLDivElement>(null);
  const [compactSearch, setCompactSearch] = React.useState(false);

  React.useLayoutEffect(() => {
    const row = rowRef.current;
    const cluster = clusterRef.current;
    if (!row || !cluster) return;
    const measure = () => {
      const rowWidth = row.getBoundingClientRect().width;
      // Not laid out yet: keep the full field rather than guess.
      if (rowWidth === 0) return;
      const leadWidth = leadRef.current?.getBoundingClientRect().width ?? 0;
      const clusterWidth = cluster.getBoundingClientRect().width;
      setCompactSearch((compact) => {
        const clusterAtFull = clusterWidth + (compact ? SEARCH_FULL_WIDTH - SEARCH_ICON_WIDTH : 0);
        return rowWidth - leadWidth - clusterAtFull < MIN_TABLIST_ROOM;
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    observer.observe(cluster);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      ref={rowRef}
      data-testid="strip-header"
      style={{
        height: TOP_ROW_HEIGHT,
        display: 'flex',
        alignItems: 'stretch',
        borderBottom: `1px solid ${T.border}`,
        background: T.surface,
        boxSizing: 'border-box',
        flexShrink: 0,
        minWidth: 0,
        ...DRAG,
      }}
    >
      {lead !== null && (
        <div ref={leadRef} style={{ display: 'flex', alignItems: 'center', flexShrink: 0 }}>
          {lead}
        </div>
      )}
      {children}
      <div data-testid="strip-drag-spacer" style={{ flex: 1, minWidth: 0, ...DRAG }} />
      <div
        ref={clusterRef}
        data-testid="strip-controls"
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: T.gapSm,
          padding: '0 14px 0 10px',
          flexShrink: 0,
          ...NO_DRAG,
        }}
      >
        <StripControls {...controls} compactSearch={compactSearch} />
      </div>
    </div>
  );
}
