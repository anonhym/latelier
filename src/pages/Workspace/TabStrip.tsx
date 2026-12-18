import React from 'react';
import { ActionIcon, Menu, Tooltip, UnstyledButton } from '@mantine/core';
import { themeVars } from '../../theme/themeVars';
import { I } from '../../icons';
import { ContextMenu } from '../../components/ContextMenu';
import type { ConnectionSummary, WorkspaceTab } from '@shared/types';
import { groupTabsByConnection } from './tabGroups';
import { tabLabel } from './tabActions';
import { isDormant } from '../../state/connections';
import { isContextMenuKey, anchorFromRect } from '../../utils/contextMenuKey';
import { formatShortcut } from '../../commands/shortcutLabel';
import { isMacRenderer } from '../../utils/platform';
import { ShareMarker } from '../../features/agentAccess/ShareMarker';
import { IconPlugConnected } from '@tabler/icons-react';
import { AGENTS_TAB_ID, stripOrder } from '../../features/agents/tabOrder';
import { isTabNavKey, movedTab, tabStopId, type TabNavKey } from './tabStripKeys';

/** The attribute a tab is found by when focus moves to it; the Agents tab's id holds a NUL, which a selector cannot carry. */
const tabKeyOf = (id: string): string => (id === AGENTS_TAB_ID ? 'agents' : id);

function findTabEl(strip: HTMLElement | null, id: string): HTMLElement | null {
  const key = tabKeyOf(id);
  const all = strip?.querySelectorAll<HTMLElement>('[data-tab-key]') ?? [];
  return Array.from(all).find((el) => el.dataset.tabKey === key) ?? null;
}

interface TabStripProps {
  tabs: WorkspaceTab[];
  /** Every saved Connection, for the group chips. Tabs of a Connection that
   *  isn't in this list still render — the list loads asynchronously. */
  connections: ConnectionSummary[];
  activeId: string | null;
  /** The preview tab, drawn italic until something keeps it (W01 §14.9). */
  previewId: string | null;
  onKeep: (id: string) => void;
  onActivate: (id: string) => void;
  onClose: (id: string) => void;
  onReorder: (orderedIds: string[]) => void;
  onOpenNewScript: () => void;
  /** W01 §14.8: whether a closed tab can be brought back, and bringing it back. */
  canReopen: boolean;
  onReopen: () => void;
  /** `+ ▾` → Open collection…: the §8 picker. */
  onOpenCollectionPicker: () => void;
  /** `+ ▾` → New aggregation on the Focused Tab's collection. */
  onNewAggregation: (tabId: string) => void;
  onTogglePin: (id: string) => void;
  /** Close `ids` as one action (Close others / Close to the right); `keepId` is the tab the menu was opened on. */
  onCloseMany: (ids: string[], keepId: string) => void;
  /** Show this collection tab's row in the navigator. */
  onReveal: (id: string) => void;
  /**
   * The Agents tab (X30 §4), drawn last and outside every Tab Group, or null
   * while it is closed. Renderer-only: it has no stored row, so it is never
   * dragged, pinned or reordered.
   */
  agentsTab?: AgentsTabProps | null;
}

export interface AgentsTabProps {
  label: string;
  focused: boolean;
  onActivate: () => void;
  onClose: () => void;
}

interface AgentsStripTabProps extends AgentsTabProps {
  /** Whether this is the strip's one tab stop (roving tabindex). */
  tabStop: boolean;
  onNavKey: (key: TabNavKey) => void;
  onTabFocus: () => void;
}

/** The Agents tab: plug icon, its page in the label, a close button; never draggable. */
function AgentsStripTab({ label, focused, onActivate, onClose, tabStop, onNavKey, onTabFocus }: AgentsStripTabProps) {
  const T = themeVars;
  const mac = isMacRenderer();
  return (
    <div
      data-testid="agents-tab"
      role="tab"
      aria-selected={focused}
      aria-label={label}
      title={label}
      data-tab-key="agents"
      className="focus-ring"
      tabIndex={tabStop ? 0 : -1}
      draggable={false}
      onClick={onActivate}
      onFocus={onTabFocus}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onActivate();
        } else if (e.target === e.currentTarget && isTabNavKey(e)) {
          e.preventDefault();
          onNavKey(e.key);
        }
      }}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: themeVars.gapXs,
        padding: '0 12px',
        fontSize: T.fsSm,
        cursor: 'pointer',
        whiteSpace: 'nowrap',
        background: focused ? T.surfaceRaised : 'transparent',
        color: focused ? T.text : T.textMuted,
        borderRight: `1px solid ${T.border}`,
        borderLeft: `3px solid ${T.accentBorder}`,
        fontWeight: focused ? 500 : undefined,
        maxWidth: 320,
      }}
    >
      <span aria-hidden style={{ display: 'flex', color: T.textMuted }}>
        <IconPlugConnected size={13} stroke={1.5} />
      </span>
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{label}</span>
      <Tooltip label={`Close tab ${formatShortcut('⌘W', mac)}`} withArrow openDelay={400}>
        <ActionIcon
          variant="subtle"
          color="gray"
          size="xs"
          onClick={(e) => {
            e.stopPropagation();
            onClose();
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
          }}
          aria-label="Close Agents tab"
        >
          {I.close}
        </ActionIcon>
      </Tooltip>
    </div>
  );
}

/** A tab's read-only marker (spec §4.4). The group chip has carried one
 *  for longer, but the strip scrolls: the chip can sit off-screen while the tab
 *  you are looking at — the one that says which query is about to run — does
 *  not. Same visual language as the chip's, deliberately. */
function ReadOnlyBadge() {
  return (
    <Tooltip label="Read-only connection" withArrow>
      <span
        aria-label="Read-only"
        style={{
          fontSize: themeVars.fsXs,
          color: themeVars.warnText,
          border: `1px solid ${themeVars.warnBorder}`,
          background: themeVars.warnSoft,
          borderRadius: 3,
          padding: '0 3px',
        }}
      >
        RO
      </span>
    </Tooltip>
  );
}

export function TabStrip({
  tabs,
  connections,
  activeId,
  previewId,
  onKeep,
  onActivate,
  onClose,
  onReorder,
  onOpenNewScript,
  canReopen,
  onReopen,
  onOpenCollectionPicker,
  onNewAggregation,
  onTogglePin,
  onCloseMany,
  onReveal,
  agentsTab = null,
}: TabStripProps) {
  const T = themeVars;
  const [dragId, setDragId] = React.useState<string | null>(null);
  const [dragOverId, setDragOverId] = React.useState<string | null>(null);
  const [menu, setMenu] = React.useState<{
    tabId: string;
    x: number;
    y: number;
    // #55/#69 — set for both a keyboard open (Shift+F10 / ContextMenu key)
    // and a mouse-driven right-click, so `ContextMenu` always has somewhere
    // to hand focus back to on close instead of stranding it on `<body>`.
    returnFocusTo?: HTMLElement | null;
  } | null>(null);
  const [collapsedGroups, setCollapsedGroups] = React.useState<Set<string>>(() => new Set());
  const stripRef = React.useRef<HTMLDivElement>(null);
  // Where keyboard focus last rested, and which Focused Tab it was chosen under:
  // once the Focused Tab changes the tab stop follows it again.
  const [rover, setRover] = React.useState<{ id: string; forFocused: string | null } | null>(null);

  // The strip never overflows vertically, so a plain vertical wheel/trackpad
  // gesture over it should scroll it sideways like a horizontal-only strip —
  // native `overflow-x: auto` only responds to deltaX. React's synthetic
  // wheel listener is passive, so preventDefault() there just warns; attach
  // a real, non-passive listener instead.
  React.useEffect(() => {
    const el = stripRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth || e.deltaY === 0) return;
      // preventDefault() cancels the browser's native scroll for the whole
      // event, not just the vertical part, so a diagonal gesture's deltaX
      // must be applied here too or it's silently dropped.
      el.scrollLeft += e.deltaY + e.deltaX;
      e.preventDefault();
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const toggleGroupCollapsed = (connectionId: string) => {
    setCollapsedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(connectionId)) next.delete(connectionId);
      else next.add(connectionId);
      return next;
    });
  };

  /** A tab's Connection is a property of the tab; dragging is not how you
   *  would change it. So a drop across groups is refused (X16 §4.4). */
  const sameGroup = (aId: string | null, bId: string) => {
    const a = tabs.find((t) => t.id === aId);
    const b = tabs.find((t) => t.id === bId);
    return !!a && !!b && a.connectionId === b.connectionId;
  };

  const handleDrop = (targetId: string) => {
    const source = tabs.find((t) => t.id === dragId);
    const target = tabs.find((t) => t.id === targetId);
    setDragId(null);
    setDragOverId(null);
    if (!source || !target || source === target) return;
    if (source.connectionId !== target.connectionId) return;

    // Permute inside the group (on-screen, pinned-first order — that's what
    // the person dragged), then write the group back into the slots it
    // occupies in *raw-position* order, not the pinned-sorted `tabs` prop.
    // `tabs` floats every pinned tab — of any Connection — ahead of every
    // unpinned one, so writing the final id list off `tabs` itself would
    // hand `reorder()` a pinned-first order and it renumbers `position`
    // sequentially in exactly the order it receives. That would put every
    // pinned tab's `position` ahead of every unpinned tab's, globally, and
    // `groupTabsByConnection` reads raw `position` to decide group order
    // (that grouping's own invariant) — so group order would break the moment
    // anyone drags within a group after anything anywhere is pinned.
    // `position` is untouched by pinning (`setPinned` only flips the
    // `pinned` column; `reorder()` is the only writer of `position`, and it
    // only runs from here), so sorting `tabs` by raw `position` recovers the
    // order every tab outside the dragged group must keep.
    const group = tabs
      .filter((t) => t.connectionId === source.connectionId)
      .map((t) => t.id);
    const from = group.indexOf(source.id);
    const to = group.indexOf(target.id);
    group.splice(from, 1);
    group.splice(to, 0, source.id);

    const byPosition = [...tabs].sort((a, b) => a.position - b.position);
    let next = 0;
    onReorder(
      byPosition.map((t) =>
        t.connectionId === source.connectionId ? group[next++] : t.id,
      ),
    );
  };

  const menuTab = menu ? tabs.find((t) => t.id === menu.tabId) : null;
  const activeTab = tabs.find((t) => t.id === activeId);
  const activeCollectionTab = activeTab?.kind === 'collection' ? activeTab : null;
  const mac = isMacRenderer();

  const groups = React.useMemo(
    () =>
      groupTabsByConnection(tabs).map((group) => ({
        ...group,
        connection: connections.find((c) => c.id === group.connectionId) ?? null,
      })),
    [tabs, connections],
  );

  // X16 §13.1 — the chip is drawn only while two or more Connections have
  // tabs, and collapsing is the chip's action: when it goes, so does every
  // collapse, so no tab is ever hidden behind a control that is not drawn.
  const showChips = groups.length >= 2;
  // Adjusted during render, not in an effect, so no frame shows the
  // collapsed group without its chip.
  const [chipsShown, setChipsShown] = React.useState(showChips);
  if (chipsShown !== showChips) {
    setChipsShown(showChips);
    if (!showChips) setCollapsedGroups(new Set());
  }

  // Bulk closes read the strip's on-screen (grouped) order, never the stored
  // one, and leave pinned tabs alone. A collapsed group's tabs are not on
  // screen, so they are not closed either.
  const bulkTargets = React.useMemo(() => {
    if (!menuTab) return { others: [], right: [] };
    const onScreen = groups
      .filter((g) => g.connectionId === menuTab.connectionId || !collapsedGroups.has(g.connectionId))
      .flatMap((g) => g.tabs);
    const at = onScreen.findIndex((t) => t.id === menuTab.id);
    const closable = (t: WorkspaceTab) => t.id !== menuTab.id && !t.pinned;
    return {
      others: onScreen.filter(closable).map((t) => t.id),
      right: onScreen.slice(at + 1).filter(closable).map((t) => t.id),
    };
  }, [groups, menuTab, collapsedGroups]);

  // The Focused Tab, Agents tab included (`activeId` is null while it is in front).
  const focusedKey = agentsTab?.focused ? AGENTS_TAB_ID : activeId;

  // Arriving at a tab in a collapsed group opens the group, or the Focused Tab
  // would be hidden behind a header. Adjusted during render, like `chipsShown`,
  // so the scroll effect below finds the tab already drawn.
  const [expandedFor, setExpandedFor] = React.useState<string | null>(focusedKey);
  if (expandedFor !== focusedKey) {
    setExpandedFor(focusedKey);
    const focusedGroup = activeTab?.connectionId;
    if (focusedGroup !== undefined && collapsedGroups.has(focusedGroup)) {
      setCollapsedGroups((prev) => {
        const next = new Set(prev);
        next.delete(focusedGroup);
        return next;
      });
    }
  }

  // The strip's tabs in on-screen order: a collapsed group's tabs are not drawn,
  // so they are not stops on the way.
  const order = React.useMemo(
    () =>
      stripOrder(
        groups.filter((g) => !collapsedGroups.has(g.connectionId)).flatMap((g) => g.tabs.map((t) => t.id)),
        agentsTab !== null,
      ),
    [groups, collapsedGroups, agentsTab],
  );
  const stopId = tabStopId(order, focusedKey, rover);

  const moveFocus = (fromId: string, key: TabNavKey) => {
    const to = movedTab(order, fromId, key);
    if (to !== null) findTabEl(stripRef.current, to)?.focus();
  };

  // A tab that becomes the Focused Tab (⌘1–9, the palette, a new tab) is
  // brought into view: the strip scrolls and the tab may be off-screen.
  React.useEffect(() => {
    if (focusedKey === null) return;
    findTabEl(stripRef.current, focusedKey)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [focusedKey]);

  return (
    <div
      ref={stripRef}
      role="tablist"
      aria-label="Open tabs"
      data-hint-anchor="startup.restore"
      // -1: a keyboard-menu close (see the `returnFocusTo` comment below)
      // needs this container to be a valid `.focus()` target, but it is not
      // itself a roving-tabindex stop — the tabs are.
      tabIndex={-1}
      style={{
        height: 32,
        display: 'flex',
        alignItems: 'stretch',
        borderBottom: `1px solid ${T.border}`,
        background: T.surface,
        flexShrink: 0,
        paddingLeft: 8,
        overflowX: 'auto',
      }}
    >
      {groups.map(({ connectionId, connection, tabs: groupTabs }) => {
        // Not a name: a Connection missing from the list is unresolved (it
        // loads asynchronously, and the window before it resolves is
        // deliberate), and a plausible-looking label would be
        // indistinguishable from a real Connection. The parenthetical says
        // "state", like '(empty)' below.
        const name = connection?.name ?? '(unresolved connection)';
        const familyName = connection?.familyName ?? null;
        const readOnly = connection?.readOnly ?? false;
        // X16.5, spec §4.4 — a *Dormant* Connection's tabs stay muted but
        // clickable (never disabled). Strictly Dormant: Connecting and
        // Failed are separate states that carry their own signals on the
        // navigator root, so muting them like this would erase the difference.
        // `isDormant` also reads `false` while `connection` is still
        // unresolved: an unresolved tab must not flash muted before its
        // Connection has even loaded.
        const dormant = isDormant(connection);
        const collapsed = collapsedGroups.has(connectionId);
        const groupActive = groupTabs.some((t) => t.id === activeId);
        const groupColor = connection?.color ?? T.border;
        return (
          <div
            key={connectionId}
            role="group"
            aria-label={readOnly ? `${name} (read-only)` : name}
            style={{
              display: 'flex',
              alignItems: 'stretch',
              // The divider between groups.
              ...(showChips ? { borderRight: `2px solid ${T.borderMed}`, marginRight: 8 } : {}),
            }}
          >
            {/* The Tab Group header: the name is the identity, the filled colour
                is the second cue — two Connections can share a palette
                family. One button, so a click anywhere on it toggles the
                group. Lit when the group holds the Focused Tab. */}
            {showChips && <button
              type="button"
              onClick={() => toggleGroupCollapsed(connectionId)}
              aria-expanded={!collapsed}
              // The visible Connection name is the accessible name (Label in Name);
              // `aria-expanded` carries the state.
              aria-label={familyName ? `${name} (${familyName})` : name}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: themeVars.gapXs,
                padding: '0 10px',
                fontSize: T.fsXs,
                fontWeight: 600,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
                border: 'none',
                // Solid text on both fills: muted text on the tint fell under 4.5:1.
                color: T.text,
                background: `color-mix(in srgb, ${groupColor} ${groupActive ? 'var(--atelier-conn-tint-active)' : 'var(--atelier-conn-tint)'}, ${T.bg})`,
                borderLeft: `3px solid ${connection?.color ?? T.border}`,
                transition: 'background 120ms',
              }}
            >
              <span
                aria-hidden
                style={{
                  display: 'inline-flex',
                  fontSize: T.fsXs,
                  transform: collapsed ? 'rotate(-90deg)' : 'rotate(0deg)',
                  transition: 'transform 120ms',
                }}
              >
                {I.chevD}
              </span>
              {/* Before the name, so the header's own controls never cover it (X30 §10.2). */}
              {connection && <ShareMarker connection={connection} />}
              <span>{name}</span>
              {/* Read-only: the Connection's Family, after its name. Clicking it is clicking the header. */}
              {familyName && (
                <span aria-hidden title={`Family: ${familyName}`} style={{ fontWeight: 400, color: T.textMuted }}>
                  {familyName}
                </span>
              )}
              {readOnly && <ReadOnlyBadge />}
            </button>}
            {!collapsed && groupTabs.map((tab) => {
              const active = tab.id === activeId;
              const over =
                dragOverId === tab.id && dragId !== tab.id && sameGroup(dragId, tab.id);
              const label = tabLabel(tab, tabs);
              const preview = tab.id === previewId;
              // Follows the label, so two same-named tabs' close buttons differ too.
              const closeLabel = `Close ${
                tab.kind === 'script'
                  ? tab.state.title || 'script'
                  : tab.kind === 'server' || tab.collection ? label : 'tab'
              }`;
              return (
                <div
                  key={tab.id}
                  data-tab-id={tab.id}
                  data-tab-key={tab.id}
                  className="focus-ring"
                  data-hint-anchor={active ? 'tabs.pin' : undefined}
                  // e2e-reliable signal for "Dormant" — the inline muted
                  // style alone is too fragile for Playwright to assert on.
                  data-dormant={dormant || undefined}
                  data-preview={preview || undefined}
                  title={`${
                    tab.kind === 'collection'
                      ? `${name} · ${tab.dbName}.${tab.collection}`
                      : `${name} · ${label}`
                  }${preview ? '\nPreview: the next single click replaces it' : ''}`}
                  draggable
                  onDragStart={() => {
                    onKeep(tab.id);
                    setDragId(tab.id);
                  }}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragOverId(tab.id);
                  }}
                  onDragEnd={() => {
                    setDragId(null);
                    setDragOverId(null);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    handleDrop(tab.id);
                  }}
                  onClick={() => onActivate(tab.id)}
                  onDoubleClick={() => onKeep(tab.id)}
                  onFocus={() => setRover({ id: tab.id, forFocused: focusedKey })}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onActivate(tab.id);
                    } else if (e.target === e.currentTarget && isTabNavKey(e)) {
                      // Focus moves; the tab is activated by Enter or Space, so
                      // arrowing past a Dormant tab does not connect it.
                      e.preventDefault();
                      moveFocus(tab.id, e.key);
                    } else if (isContextMenuKey(e)) {
                      // #55 — the tab is already the widget's own focusable
                      // element (unlike the grid/tree surfaces), so it is
                      // both the anchor and the default focus-return target —
                      // right for Pin/Unpin and for Escape/click-outside,
                      // which leave this exact tab in place. Close tab is the
                      // one item that destroys it; see its own
                      // `focusReturnTo` override below.
                      e.preventDefault();
                      setMenu({
                        tabId: tab.id,
                        ...anchorFromRect(e.currentTarget.getBoundingClientRect()),
                        returnFocusTo: e.currentTarget,
                      });
                    }
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    // #69 — same target the keyboard path above uses: the
                    // tab is right-clicked while it already has (or is) the
                    // sensible focus-return element, so Escape/click-away no
                    // longer strands focus on `<body>` after a right-click.
                    setMenu({
                      tabId: tab.id,
                      x: e.clientX,
                      y: e.clientY,
                      returnFocusTo: e.currentTarget,
                    });
                  }}
                  role="tab"
                  aria-selected={active}
                  // The Connection is in the name too: a tab that only says
                  // "orders" does not tell a screen-reader user which server
                  // the query would run against.
                  // The italic label is a visual cue only; the name says "preview" too.
                  aria-label={`${label} — ${name}${readOnly ? ' (read-only)' : ''}${preview ? ' (preview)' : ''}`}
                  tabIndex={tab.id === stopId ? 0 : -1}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: themeVars.gapXs,
                    padding: '0 12px',
                    fontSize: T.fsSm,
                    cursor: 'pointer',
                    whiteSpace: 'nowrap',
                    background: active ? T.surfaceRaised : 'transparent',
                    // Dormant wins over the active highlight's full-contrast
                    // text: the tab you're looking at can be the one whose
                    // Connection just dropped, and that pane is about to show
                    // the not-connected state, not the grid the color would
                    // otherwise imply is current.
                    color: dormant ? T.textGhost : active ? T.text : T.textMuted,
                    borderRight: `1px solid ${T.border}`,
                    // The Connection's colour on every tab, chip or not.
                    borderLeft: `3px solid ${groupColor}`,
                    boxShadow: over ? `inset 0 -2px 0 ${T.accentBorder}` : undefined,
                    fontWeight: active ? 500 : undefined,
                    opacity: dragId === tab.id ? 0.6 : dormant ? 0.6 : 1,
                  }}
                >
                  {tab.pinned && (
                    <Tooltip label="Pinned" withArrow>
                      <span
                        style={{ fontSize: T.fsXs, color: T.accentInk, lineHeight: 1 }}
                        aria-label="Pinned"
                      >
                        ●
                      </span>
                    </Tooltip>
                  )}
                  <span aria-hidden style={{ display: 'flex', color: T.textMuted }}>
                    {tab.kind === 'script'
                      ? I.code
                      : tab.kind === 'server'
                        ? I.server
                        : tab.state.activeView === 'aggregation'
                        ? I.sum
                        : I.coll}
                  </span>
                  <span style={preview ? { fontStyle: 'italic' } : undefined}>{label}</span>
                  {readOnly && <ReadOnlyBadge />}
                  <Tooltip label={`Close tab ${formatShortcut('⌘W', mac)}`} withArrow openDelay={400}>
                  <ActionIcon
                    variant="subtle"
                    color="gray"
                    size="xs"
                    onClick={(e) => {
                      e.stopPropagation();
                      onClose(tab.id);
                    }}
                    onKeyDown={(e) => {
                      // Enter/Space already fire onClick on a <button>; stop
                      // propagation so the parent tab's keydown handler doesn't
                      // re-activate the tab we're about to close.
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.stopPropagation();
                      }
                    }}
                    aria-label={closeLabel}
                  >
                    {I.close}
                  </ActionIcon>
                  </Tooltip>
                </div>
              );
            })}
          </div>
        );
      })}
      {agentsTab && (
        <AgentsStripTab
          {...agentsTab}
          tabStop={stopId === AGENTS_TAB_ID}
          onNavKey={(key) => moveFocus(AGENTS_TAB_ID, key)}
          onTabFocus={() => setRover({ id: AGENTS_TAB_ID, forFocused: focusedKey })}
        />
      )}
      <Menu position="bottom-start">
        <Menu.Target>
          <UnstyledButton
            aria-label="New tab"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: themeVars.gapXs,
              padding: '0 10px',
              color: T.textMuted,
              fontSize: T.fsSm,
              flexShrink: 0,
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

      {menu && menuTab && (
        <ContextMenu
          menu={{
            x: menu.x,
            y: menu.y,
            returnFocusTo: menu.returnFocusTo,
            items: [
              {
                kind: 'item',
                label: menuTab.pinned ? 'Unpin tab' : 'Pin tab',
                onClick: () => onTogglePin(menu.tabId),
              },
              {
                kind: 'item',
                label: 'Close tab',
                onClick: () => onClose(menu.tabId),
                // #70 — overrides `menu.returnFocusTo` (the tab itself):
                // Close destroys that exact DOM node, once `tabs.close`
                // resolves and the tab unmounts, so focusing it is a silent
                // no-op and focus drops to <body>. The strip container is
                // the one thing that survives — for the tab that closed,
                // the last tab, and the only tab alike. A thunk (not
                // `stripRef.current` directly) — see `focusReturnTo`'s own
                // docstring for why a bare ref read here is refused at lint.
                focusReturnTo: () => stripRef.current,
              },
              {
                kind: 'item',
                label: 'Close others',
                onClick: () => onCloseMany(bulkTargets.others, menu.tabId),
                disabled: bulkTargets.others.length === 0,
                disabledTitle: 'No other unpinned tabs',
              },
              {
                kind: 'item',
                label: 'Close to the right',
                onClick: () => onCloseMany(bulkTargets.right, menu.tabId),
                disabled: bulkTargets.right.length === 0,
                disabledTitle: 'No unpinned tabs to the right',
              },
              {
                kind: 'item',
                label: 'Reopen closed tab',
                onClick: onReopen,
                disabled: !canReopen,
                disabledTitle: 'No closed tab to reopen',
              },
              ...(menuTab.kind === 'collection'
                ? [
                    {
                      kind: 'item' as const,
                      label: 'Reveal in sidebar',
                      onClick: () => onReveal(menu.tabId),
                    },
                  ]
                : []),
            ],
          }}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  );
}
