import React from 'react';
import { AppShell } from '@mantine/core';
import { themeVars } from '../../theme/themeVars';
import { confirmDestructive } from '../../utils/confirm';
import { getErrorMessage } from '../../api/atelier';
import { notify } from '../../theme/notifications';
import type { WorkspaceTab, ConnectionSummary, FirstStepId } from '@shared/types';
import type { WorkspaceTabsState } from '../../state/workspaceTabs';
import { ConnectionSwitcher, type ConnectionSwitcherProps } from '../../features/connections/ConnectionSwitcher';
import { TitleBar } from './TitleBar';
import { TabStrip, type AgentsTabProps } from './TabStrip';
import { StripHeader } from './StripControls';
import { NavTopRow, SidebarToggle, TrafficLightInset } from './NavTopRow';
import { NO_DRAG } from './appRegion';
import type { SidebarMode } from '../../features/agents/useSidebarMode';
import { reopenClosedTab } from './reopenClosedTab';
import { activateTab, closeTabGuarded } from './tabActions';
import { ResizeHandle } from './ResizeHandle';
import {
  DbCollectionNavigator,
  type NavigatorDialogRequest,
  type NavigatorOpenInput,
  type NavigatorRevealInput,
} from './DbCollectionNavigator';
import { useSettings } from '../SettingsContext';
import { usePaletteApi } from '../../commands/CommandPalette';
import { FirstStepsSection } from '../../features/firstSteps/FirstStepsSection';
import { useHints } from '../../hints/HintsContext';
import { useWorkspacePanelPrefs } from './useWorkspacePanelPrefs';
import { useConnectionDialogs } from './useConnectionDialogs';
import type { NavigatorData } from './useNavigatorData';
import { isViewCollection } from './isViewCollection';

// Returns a fragment: AppShell places .Header/.Navbar/.Main by CSS grid on direct children, so a wrapper here would break layout.
export interface ShellSectionProps {
  focusedConnection: ConnectionSummary | null;
  switcherProps: Omit<ConnectionSwitcherProps, 'variant'>;
  settings: ReturnType<typeof useSettings>;
  palette: ReturnType<typeof usePaletteApi>;
  shellOpen: boolean;
  setShellOpen: React.Dispatch<React.SetStateAction<boolean>>;
  tabs: WorkspaceTabsState;
  connections: ConnectionSummary[];
  /** Connections with a tab of any kind open. */
  connectionsWithTabs: ReadonlySet<string>;
  /** True until the first Connections list arrives: an empty list then is not "none saved". */
  connectionsLoading: boolean;
  active: WorkspaceTab | null;
  scratchConnectionId: string | null;
  /** The §8 "Open collection" picker, from the strip's `+ ▾`. */
  onOpenCollectionPicker: () => void;
  hints: ReturnType<typeof useHints>;
  openConnection: (id: string) => void;
  panelPrefs: ReturnType<typeof useWorkspacePanelPrefs>;
  connectionDialogs: ReturnType<typeof useConnectionDialogs>;
  /** The navigator's tree, owned by Workspace so it survives the sidebar collapsing. */
  navigatorData: NavigatorData;
  /** Opens the reference-rules drawer for the Focused Tab's collection. */
  onOpenReferences: () => void;
  /** A collection dialog to open from outside the navigator, and its reset. */
  navigatorDialogRequest: NavigatorDialogRequest | null;
  onNavigatorDialogHandled: () => void;
  /**
   * The row the navigator is to reveal, owned by Workspace so the palette's
   * Reveal in navigator can ask for one too; null once it has landed.
   */
  navigatorRevealRequest: NavigatorRevealInput | null;
  setNavigatorRevealRequest: (request: NavigatorRevealInput | null) => void;
  /** Shows how to do a First step; see `FirstStepsSection`. */
  onFirstStep: (id: FirstStepId) => string | null;
  /** The strip's Inspector toggle, the right-hand twin of the sidebar toggle. */
  builderToggle: { open: boolean; available: boolean; onToggle: () => void };
  /** Agents mode (X30 §2–§4): the switch, the Agents sidebar and the Agents tab. */
  agents: {
    mode: SidebarMode;
    onMode: (mode: SidebarMode) => void;
    needsYou: number;
    sidebar: React.ReactNode;
    /** The Agents tab in the strip, or null while it is closed. */
    tab: AgentsTabProps | null;
    /** A stored tab is coming forward: the Agents tab steps back. */
    onStoredTabFocus: () => void;
  };
}

export function ShellSection({
  focusedConnection,
  switcherProps,
  settings,
  palette,
  shellOpen,
  setShellOpen,
  tabs,
  connections,
  connectionsWithTabs,
  connectionsLoading,
  active,
  scratchConnectionId,
  onOpenCollectionPicker,
  hints,
  openConnection,
  panelPrefs,
  connectionDialogs,
  navigatorData,
  onOpenReferences,
  navigatorDialogRequest,
  onNavigatorDialogHandled,
  navigatorRevealRequest,
  setNavigatorRevealRequest,
  onFirstStep,
  builderToggle,
  agents,
}: ShellSectionProps) {
  const T = themeVars;
  const { sidebarCollapsed, toggleSidebar, leftWidth, setLeftWidth, commitLeftWidth } = panelPrefs;
  const { openEditConnectionModal, requestDisconnect } = connectionDialogs;
  const sidebarToggleRef = useSidebarToggleFocus(sidebarCollapsed);

  const activate = (id: string) => {
    agents.onStoredTabFocus();
    void activateTab({ tabs, connections, recordSessionEvent: hints.recordSessionEvent, openConnection }, id);
  };

  // One prompt for the lot, naming how many pipelines would be lost. If the
  // active tab is among them, the tab the menu was opened on takes over first,
  // so focus never passes through a tab that is about to close.
  const closeMany = async (ids: string[], keepId: string) => {
    const dirty = ids.filter((id) => {
      const t = tabs.tabs.find((x) => x.id === id);
      return t?.kind === 'collection' && !!t.state.aggregation?.dirty;
    }).length;
    if (dirty > 0) {
      const proceed = await confirmDestructive({
        title: 'Discard unsaved pipeline changes?',
        body:
          dirty === 1
            ? '1 tab being closed has pipeline edits that have not been saved. Closing it discards them.'
            : `${dirty} tabs being closed have pipeline edits that have not been saved. Closing them discards them.`,
        confirmLabel: 'Discard and close',
      });
      if (!proceed) return;
    }
    // One tab failing to close (or to take focus) never stops the rest; the
    // failures are reported once at the end.
    if (tabs.activeId && ids.includes(tabs.activeId)) {
      try {
        await tabs.setActive(keepId);
      } catch (err) {
        notify.error(getErrorMessage(err, 'Could not switch to the tab'));
      }
    }
    let failed = 0;
    let lastError: unknown;
    for (const id of ids) {
      try {
        await tabs.close(id);
      } catch (err) {
        failed++;
        lastError = err;
      }
    }
    if (failed > 0) {
      notify.error(
        `${failed === 1 ? '1 tab' : `${failed} tabs`} could not be closed: ${getErrorMessage(lastError, 'close failed')}`,
      );
    }
  };

  // Activating the tab makes the navigator expand its database and load its
  // collections (the active-tab follow); opening the root and the database
  // here also covers a sidebar that is collapsed and so not following anything.
  const reveal = (id: string) => {
    const t = tabs.tabs.find((x) => x.id === id);
    if (t?.kind !== 'collection') return;
    activate(id);
    if (sidebarCollapsed) toggleSidebar();
    navigatorData.dispatch({ type: 'expandedConnSet', id: t.connectionId });
    navigatorData.dispatch({
      type: 'dbExpandedSet',
      connectionId: t.connectionId,
      dbName: t.dbName,
      value: true,
    });
    setNavigatorRevealRequest({ connectionId: t.connectionId, dbName: t.dbName, collection: t.collection });
  };

  const openCollections = React.useMemo(() => tabs.tabs.filter((t) => t.kind === 'collection'), [tabs.tabs]);
  // Connect, then land on that Connection's root so the next keys walk its databases.
  const switchAndReveal = (id: string) => {
    switcherProps.onSwitch(id);
    navigatorData.dispatch({ type: 'expandedConnSet', id });
    setNavigatorRevealRequest({ connectionId: id });
  };
  // Nothing saved: the welcome canvas fills the window (C03 §13.1). Its bar
  // keeps the search field and Settings; there is no tab strip or navigator
  // around nothing.
  if (!connectionsLoading && connections.length === 0) {
    return (
      <AppShell.Header withBorder={false} style={{ background: 'transparent' }}>
        <TitleBar onOpenSettings={() => settings.open()} onOpenPalette={palette.toggle} />
      </AppShell.Header>
    );
  }

  // While the Agents tab is in front no stored tab is selected, though `tabs.activeId` keeps its id.
  const stripActiveId = agents.tab?.focused ? null : tabs.activeId;
  const agentsTab = agents.tab ? { ...agents.tab, needsYou: agents.needsYou } : null;
  const toggle = (
    <SidebarToggle ref={sidebarToggleRef} sidebarCollapsed={sidebarCollapsed} onToggle={toggleSidebar} />
  );

  // The navigator comes first in the DOM, so Tab walks the sidebar, then the
  // strip, then the page. AppShell places the parts by grid, not by order.
  return (
    <>
      {/* DO NOT set `position` on AppShell.Navbar — Mantine's fixed-mode `top` offset becomes a layout shift under `position: relative`. Wrap the resize handle in an inner relative div instead. */}
      {/* `minHeight: 0` is load-bearing: without it the row inflates to the tree's full min-content height instead of scrolling internally. */}
      <AppShell.Navbar withBorder={false} style={{ minHeight: 0, minWidth: 0 }}>
        <div
          style={{
            position: 'relative',
            height: '100%',
            minHeight: 0,
            display: 'flex',
            flexDirection: 'column',
            overflow: 'visible',
            background: T.surface,
            borderRight: sidebarCollapsed ? 'none' : `1px solid ${T.border}`,
          }}
        >
          {!sidebarCollapsed && (
            <>
              <NavTopRow toggle={toggle} mode={agents.mode} onMode={agents.onMode} needsYou={agents.needsYou} />
              {agents.mode === 'agents' ? (
                agents.sidebar
              ) : (
              // Fills what the top row leaves; the trigger row takes its own
              // height and the navigator the rest, so neither runs past the
              // navbar's bottom.
              <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
              {/* The one trigger of the Switcher in the chrome (W01 §16.5): above the tree, Databases mode only. */}
              {/* 34px with a rule under it: the same row height and line as the collection's sub-tab strip beside it. */}
              <div
                style={{
                  height: 34,
                  boxSizing: 'border-box',
                  padding: '0 8px',
                  display: 'flex',
                  alignItems: 'center',
                  borderBottom: `1px solid ${themeVars.border}`,
                  flexShrink: 0,
                }}
              >
                <ConnectionSwitcher
                  {...switcherProps}
                  variant="nav"
                  onSwitch={switchAndReveal}
                />
              </div>
              {/* The navigator sizes itself to `height: 100%`: this box is what that resolves against. */}
              <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
              <DbCollectionNavigator
                connections={connections}
                connectionsWithTabs={tabs.loading ? undefined : connectionsWithTabs}
                emptyAction={<ConnectionSwitcher {...switcherProps} variant="hint" onSwitch={switchAndReveal} />}
                focusedConnectionId={focusedConnection?.id ?? null}
                activeDbName={active?.dbName ?? null}
                activeCollection={active?.collection ?? null}
                onOpenCollection={(input: NavigatorOpenInput, opts) => {
                  agents.onStoredTabFocus();
                  void tabs.openCollection({ ...input, reuseExisting: opts.reuseExisting, preview: opts.preview });
                }}
                onOpenAggregation={(input: NavigatorOpenInput) => {
                  agents.onStoredTabFocus();
                  void tabs.openAggregation(input);
                }}
                onEditConnection={openEditConnectionModal}
                onDisconnect={requestDisconnect}
                openCollections={openCollections}
                onOpenServer={switcherProps.onManage}
                onAddConnection={switcherProps.onAdd}
                footer={<FirstStepsSection onStep={onFirstStep} />}
                onCollectionDropped={(connectionId, dbName, collection) => {
                  void tabs.closeForNamespace({ connectionId, dbName, collection });
                }}
                onDatabaseDropped={(connectionId, dbName) => {
                  void tabs.closeForNamespace({ connectionId, dbName });
                }}
                onCollectionRenamed={(connectionId, dbName, oldName, newName) => {
                  void tabs.retargetCollection({
                    connectionId,
                    dbName,
                    collection: oldName,
                    newCollection: newName,
                  });
                }}
                onOpenReferences={onOpenReferences}
                data={navigatorData}
                revealRequest={navigatorRevealRequest}
                onRevealHandled={() => setNavigatorRevealRequest(null)}
                dialogRequest={navigatorDialogRequest}
                onDialogRequestHandled={onNavigatorDialogHandled}
              />
              </div>
              </div>
              )}
              <div
                style={{
                  position: 'absolute',
                  top: 0,
                  right: 0,
                  bottom: 0,
                  width: 4,
                  zIndex: 3,
                  display: 'flex',
                  // It runs up through the drag row: opt out, or its top drags the window instead of resizing.
                  ...NO_DRAG,
                }}
              >
                <ResizeHandle
                  edge="left"
                  value={leftWidth}
                  min={184}
                  max={560}
                  onChange={setLeftWidth}
                  onCommit={commitLeftWidth}
                  ariaLabel="Resize navigator"
                />
              </div>
            </>
          )}
        </div>
      </AppShell.Navbar>

      <AppShell.Header withBorder={false} style={{ display: 'flex', flexDirection: 'column', background: 'transparent' }}>
        <StripHeader
          // Collapsed, the navigator's top row is gone: its inset and toggle lead the strip instead.
          lead={
            sidebarCollapsed ? (
              <>
                <TrafficLightInset />
                {toggle}
              </>
            ) : null
          }
          controls={{
            tabs: tabs.tabs,
            connections,
            activeId: stripActiveId,
            agentsTab,
            onActivate: activate,
            onOpenCollectionPicker,
            onOpenNewScript: () => {
              if (!scratchConnectionId) return;
              void tabs.openScript({ connectionId: scratchConnectionId });
            },
            onNewAggregation: (id) => {
              const t = tabs.tabs.find((x) => x.id === id);
              if (t?.kind === 'collection') {
                void tabs.openAggregation({ connectionId: t.connectionId, dbName: t.dbName, collection: t.collection });
              }
            },
            onOpenPalette: palette.toggle,
            shellOpen,
            shellAvailable: !!focusedConnection,
            onToggleShell: () => setShellOpen((v) => !v),
            onOpenSettings: () => settings.open(),
            builderOpen: builderToggle.open,
            builderAvailable: builderToggle.available,
            onToggleBuilder: builderToggle.onToggle,
          }}
        >
        <TabStrip
          tabs={tabs.tabs}
          connections={connections}
          activeId={stripActiveId}
          previewId={tabs.previewId}
          onKeep={tabs.keepTab}
          canReopen={tabs.closedCount > 0}
          onReopen={() => void reopenClosedTab(tabs, connections, connectionsLoading)}
          onActivate={activate}
          onClose={(id) => void closeTabGuarded(tabs, id)}
          onReorder={(ids) => void tabs.reorder(ids)}
          onTogglePin={(id) => {
            const t = tabs.tabs.find((x) => x.id === id);
            if (t) void tabs.setPinned(id, !t.pinned);
          }}
          onCloseMany={(ids, keepId) => void closeMany(ids, keepId)}
          onReveal={reveal}
          agentsTab={agentsTab}
          isView={(t) =>
            t.kind === 'collection' && isViewCollection(navigatorData.tree, t.connectionId, t.dbName, t.collection)
          }
        />
        </StripHeader>
      </AppShell.Header>

    </>
  );
}

/**
 * The sidebar toggle swaps places whenever the sidebar opens or closes:
 * collapsing it unmounts the navigator's top row and mounts the toggle in the
 * strip's lead, and expanding does the reverse. When the toggle held focus (it
 * was pressed, or ⌘B came while it was focused), focus follows to its
 * replacement rather than falling to `<body>`. Focus anywhere else stays put.
 *
 * Holding focus is tracked by `focusin`, not blur: removing a focused node
 * fires no `focusin`, so the mark survives the unmount it is needed for.
 */
function useSidebarToggleFocus(sidebarCollapsed: boolean) {
  const toggleRef = React.useRef<HTMLButtonElement>(null);
  const toggleHeldFocus = React.useRef(false);
  React.useEffect(() => {
    const onFocusIn = (e: FocusEvent) => {
      toggleHeldFocus.current = e.target !== null && e.target === toggleRef.current;
    };
    document.addEventListener('focusin', onFocusIn);
    return () => document.removeEventListener('focusin', onFocusIn);
  }, []);
  React.useLayoutEffect(() => {
    if (!toggleHeldFocus.current) return;
    const lost = document.activeElement === null || document.activeElement === document.body;
    if (lost) toggleRef.current?.focus();
  }, [sidebarCollapsed]);
  return toggleRef;
}
