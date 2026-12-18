import React from 'react';
import { AppShell } from '@mantine/core';
import { themeVars } from '../../theme/themeVars';
import { confirmDestructive } from '../../utils/confirm';
import { getErrorMessage } from '../../api/atelier';
import { notify } from '../../theme/notifications';
import type { WorkspaceTab, ConnectionSummary } from '@shared/types';
import type { WorkspaceTabsState } from '../../state/workspaceTabs';
import type { ConnectionSwitcherProps } from '../../features/connections/ConnectionSwitcher';
import { TitleBar } from './TitleBar';
import { LocationBreadcrumb } from './LocationBreadcrumb';
import { locationModel } from './locationModel';
import { TabStrip, type AgentsTabProps } from './TabStrip';
import { AgentsModeSwitch } from '../../features/agents/AgentsModeSwitch';
import { AgentsBreadcrumb } from '../../features/agents/AgentsBreadcrumb';
import type { AgentsCrumb, AgentsPage } from '../../features/agents/agentsPage';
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
  /** True until the first Connections list arrives: an empty list then is not "none saved". */
  connectionsLoading: boolean;
  connectionsWithTabs: Set<string>;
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
  /** The title bar's Inspector toggle, the right-hand twin of the sidebar toggle. */
  builderToggle: { open: boolean; available: boolean; onToggle: () => void };
  /** Agents mode (X30 §2–§4): the switch, the Agents sidebar, the Agents tab and its breadcrumb. */
  agents: {
    mode: SidebarMode;
    onMode: (mode: SidebarMode) => void;
    needsYou: number;
    sidebar: React.ReactNode;
    /** The Agents tab in the strip, or null while it is closed. */
    tab: AgentsTabProps | null;
    /** The breadcrumb while the Agents tab is in front, else null. */
    breadcrumb: AgentsCrumb[] | null;
    /** A crumb opens its page. */
    onNavigate: (page: AgentsPage) => void;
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
  connectionsLoading,
  connectionsWithTabs,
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
  builderToggle,
  agents,
}: ShellSectionProps) {
  const T = themeVars;
  const { sidebarCollapsed, toggleSidebar, leftWidth, setLeftWidth, commitLeftWidth } = panelPrefs;
  const { openEditConnectionModal, requestDisconnect } = connectionDialogs;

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

  const location = locationModel(active, connections);
  const openCollections = React.useMemo(() => tabs.tabs.filter((t) => t.kind === 'collection'), [tabs.tabs]);
  const titleBarProps = {
    sidebarCollapsed,
    onToggleSidebar: toggleSidebar,
    onOpenSettings: () => settings.open(),
    onOpenPalette: palette.toggle,
    shellOpen,
    shellAvailable: !!focusedConnection,
    onToggleShell: () => setShellOpen((v) => !v),
    builderOpen: builderToggle.open,
    builderAvailable: builderToggle.available,
    onToggleBuilder: builderToggle.onToggle,
  };

  // Nothing saved: the welcome canvas fills the window (C03 §13.1). The title
  // bar keeps the search field and Settings; there is no breadcrumb, tab strip
  // or navigator around nothing.
  if (!connectionsLoading && connections.length === 0) {
    return (
      <AppShell.Header withBorder={false} style={{ background: 'transparent' }}>
        <TitleBar bare {...titleBarProps} />
      </AppShell.Header>
    );
  }

  return (
    <>
      <AppShell.Header
        withBorder={false}
        style={{ display: 'flex', flexDirection: 'column', background: 'transparent' }}
      >
        <TitleBar
          breadcrumb={
            agents.breadcrumb ? (
              <AgentsBreadcrumb crumbs={agents.breadcrumb} onNavigate={agents.onNavigate} />
            ) : (
            // No breadcrumb until the first list arrives, or with no Connection to name.
            location && (
              <LocationBreadcrumb
                model={location}
                active={active}
                switcherProps={switcherProps}
                caches={navigatorData.tree.caches}
                loadDbs={(id) => void navigatorData.loadDbs(id)}
                loadColls={(id, db) => void navigatorData.loadColls(id, db)}
                onOpenCollection={(input, { newTab }) =>
                  void tabs.openCollection({ ...input, reuseExisting: !newTab })
                }
                onChooseCollection={palette.openCollections}
              />
            ))
          }
          {...titleBarProps}
        />
        <TabStrip
          tabs={tabs.tabs}
          connections={connections}
          // While the Agents tab is in front no stored tab is selected, though `tabs.activeId` keeps its id.
          activeId={agents.tab?.focused ? null : tabs.activeId}
          previewId={tabs.previewId}
          onKeep={tabs.keepTab}
          onOpenCollectionPicker={onOpenCollectionPicker}
          onNewAggregation={(id) => {
            const t = tabs.tabs.find((x) => x.id === id);
            if (t?.kind === 'collection') {
              void tabs.openAggregation({ connectionId: t.connectionId, dbName: t.dbName, collection: t.collection });
            }
          }}
          onOpenNewScript={() => {
            if (!scratchConnectionId) return;
            void tabs.openScript({ connectionId: scratchConnectionId });
          }}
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
          agentsTab={agents.tab ? { ...agents.tab, needsYou: agents.needsYou } : null}
          isView={(t) =>
            t.kind === 'collection' && isViewCollection(navigatorData.tree, t.connectionId, t.dbName, t.collection)
          }
        />
      </AppShell.Header>

      {/* DO NOT set `position` on AppShell.Navbar — Mantine's fixed-mode `top` offset becomes a layout shift under `position: relative`. Wrap the resize handle in an inner relative div instead. */}
      {/* `minHeight: 0` is load-bearing: without it the row inflates to the tree's full min-content height instead of scrolling internally. */}
      <AppShell.Navbar withBorder={false} style={{ minHeight: 0, minWidth: 0 }}>
        <div
          style={{
            position: 'relative',
            height: '100%',
            display: 'flex',
            flexDirection: 'column',
            overflow: 'visible',
            background: T.surface,
            borderRight: sidebarCollapsed ? 'none' : `1px solid ${T.border}`,
          }}
        >
          {!sidebarCollapsed && (
            <>
              <AgentsModeSwitch mode={agents.mode} onChange={agents.onMode} needsYou={agents.needsYou} />
              {agents.mode === 'agents' ? (
                agents.sidebar
              ) : (
              // Fills what the mode switch leaves: the navigator's own `height: 100%`
              // would take the whole column and run over the status bar.
              <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
              <DbCollectionNavigator
                connections={connections}
                connectionsWithTabs={connectionsWithTabs}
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
                }}
              >
                <ResizeHandle
                  edge="left"
                  value={leftWidth}
                  min={160}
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
    </>
  );
}
