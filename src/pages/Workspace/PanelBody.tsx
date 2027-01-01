import React from 'react';
import { AppShell, Button, Tabs, Tooltip, VisuallyHidden } from '@mantine/core';
import { formatShortcut } from '../../commands/shortcutLabel';
import { isMacRenderer } from '../../utils/platform';
import { ACTIVE_TAB_SHADOW } from './activeTabStyle';
import {
  Group as PanelGroup,
  Panel,
  Separator as PanelResizeHandle,
  type PanelImperativeHandle,
} from 'react-resizable-panels';
import { getErrorMessage } from '../../api/atelier';
import { notify } from '../../theme/notifications';
import { themeVars } from '../../theme/themeVars';
import { I } from '../../icons';
import { isKnownNotConnected } from '../../state/connections';
import { ownGet } from '../../utils/ownProperty';
import { PaneState } from '../../components/PaneState';
import type {
  CollectionView,
  CollectionTab,
  ScriptTab as ScriptTabType,
  WorkspaceTab,
  ConnectionSummary,
  AggregationTabState,
  SavedQuerySummary,
  ScriptTabState,
  SchemaTabState,
} from '@shared/types';
import type { WorkspaceTabsState } from '../../state/workspaceTabs';
import type { SuggestionContext } from '../../features/fieldSuggestions/types';
import { ConnectionSwitcher, type ConnectionSwitcherProps } from '../../features/connections/ConnectionSwitcher';
import { ReferenceDrawer } from '../../features/references/ReferenceDrawer';
import type { UseReferenceRulesResult } from '../../features/references/useReferenceRules';
import {
  asPercent,
  BUILDER_COLLAPSED_PX,
  BUILDER_DEFAULT_PX,
  BUILDER_MAX_PX,
  BUILDER_MIN_PX,
  isUserChosenBuilderSplit,
} from './panelSizes';
import { AggregationTab } from './Aggregation/AggregationTab';
import { StructureViewConnected } from './StructureViewConnected';
import type { IndexCreateRequest } from '../IndexesTab';
import { QueryBar } from './QueryBar';
import { ResultViewer } from './ResultViewer';
import { BuilderPane } from './BuilderPane';
import { openSavedPipeline, renameOpenPipelines, unlinkOpenPipelines } from './savedActions';
import type { SavedScriptActions } from './ScriptSaveControls';
import { ResizeHandle } from './ResizeHandle';
import { Inspector, type InspectorTab, type PlanRequest } from './Inspector';
import { MongoShellPane } from './MongoShellPane';
import { ScriptTab } from './ScriptTab';
import { ServerTab } from './ServerTab';
import { closeTabGuarded } from './tabActions';
import { CollectionHeader } from './CollectionHeader';
import {
  CollectionWorkspaceProvider,
  type CollectionWorkspaceActions,
  type CollectionWorkspaceMeta,
} from './context';
import { useConnectionTransfer } from '../../features/connections/ConnectionTransferProvider';
import { useWorkspacePanelPrefs } from './useWorkspacePanelPrefs';
import { ONE_PANEL_BUILDER_PX } from './sidePanels';
import { GENERIC_CONNECT_ERROR, type NavigatorData } from './useNavigatorData';
import { ConnectedCanvas } from './ConnectedCanvas';
import { WelcomeCanvas } from './WelcomeCanvas';
import { mostRecentlyConnected } from './locationModel';
import type { ConnectErrorInfo } from './navigatorTreeReducer';
import { latestFailedConnection } from './resultPaneState';
import { LiveView } from './Live/LiveView';
import { useLiveFeed } from './Live/liveFeedStore';
import { useCollectionTabActions } from './useCollectionTabActions';
import { useDocumentDialogs } from './useDocumentDialogs';
import type { ReferenceDrawerState } from './useReferenceDrawer';

// The stored value stays `structure`: only the label changed, so no tab state migrates.
const SUB_TABS: ReadonlyArray<{
  key: CollectionView;
  label: string;
  icon: React.ReactNode;
  shortcut: string;
}> = [
  { key: 'documents', label: 'Documents', icon: I.doc, shortcut: '⌥1' },
  { key: 'aggregation', label: 'Aggregation', icon: I.sum, shortcut: '⌥2' },
  { key: 'structure', label: 'Schema & indexes', icon: I.schema, shortcut: '⌥3' },
  { key: 'live', label: 'Live', icon: I.live, shortcut: '⌥4' },
];

/**
 * The Documents / Aggregation / Schema & indexes / Live strip (W01 §14.5). Mantine's `Tabs` gives it the
 * tablist pattern (arrow keys, Home/End, a single tab stop, aria-controls). It
 * must sit inside the same `<Tabs>` root as the `Tabs.Panel`s: Mantine only
 * sets a tab's `aria-controls` once its panel is mounted. It shares its row with
 * the collection header, as a sibling: a tablist holds only tabs.
 */
function SubTabStrip({ active, tabId }: { active: CollectionView; tabId: string }) {
  const T = themeVars;
  const live = useLiveFeed(tabId).status !== 'idle';
  return (
    <Tabs.List
      aria-label="Collection view"
      style={{
        height: '100%',
        flexWrap: 'nowrap',
        alignItems: 'stretch',
        flexShrink: 0,
        paddingLeft: 12,
      }}
    >
      {SUB_TABS.map((t) => {
        const selected = t.key === active;
        return (
          <Tooltip key={t.key} label={`${t.label} ${formatShortcut(t.shortcut, isMacRenderer())}`} withArrow openDelay={400}>
          <Tabs.Tab
            value={t.key}
            data-hint-anchor={t.key === 'aggregation' ? 'aggregation.preview' : undefined}
            leftSection={
              <span aria-hidden="true" style={{ display: 'inline-flex', opacity: 0.7 }}>
                {t.icon}
              </span>
            }
            style={{
              padding: '0 11px',
              fontSize: T.fsXs,
              fontWeight: 600,
              whiteSpace: 'nowrap',
              background: 'transparent',
              color: selected ? T.text : T.textMuted,
              border: 'none',
              borderBottom: 'none',
              boxShadow: selected ? ACTIVE_TAB_SHADOW : undefined,
              borderRadius: 0,
            }}
          >
            {t.label}
            {t.key === 'live' && live && (
              <>
                <span
                  aria-hidden="true"
                  data-testid="live-on-dot"
                  style={{
                    display: 'inline-block',
                    width: 6,
                    height: 6,
                    marginLeft: 6,
                    borderRadius: '50%',
                    background: T.greenDot,
                    verticalAlign: 'middle',
                  }}
                />
                <VisuallyHidden>on</VisuallyHidden>
              </>
            )}
          </Tabs.Tab>
          </Tooltip>
        );
      })}
    </Tabs.List>
  );
}

/**
 * The database the Shell opens on: the focused tab's own. Taken from the tab
 * and not from `collection`, which is null while the workspace meta loads even
 * though a collection tab is active. A script tab with a blank field has none,
 * so the connection's default database applies.
 */
function shellDbName(active: WorkspaceTab | null): string | undefined {
  if (active?.kind === 'collection') return active.dbName;
  if (active?.kind === 'script') return active.state.dbName?.trim() || undefined;
  return undefined;
}

function CenteredPane({ children }: { children: React.ReactNode }) {
  const T = themeVars;
  return (
    <div
      style={{
        flex: 1,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        color: T.textMuted,
      }}
    >
      {children}
    </div>
  );
}

/** A pane with no live connection behind it says why, in the words of the state it is in. */
function ConnectionPane({
  conn,
  connectError,
  onConnect,
  extraActions,
}: {
  conn: ConnectionSummary;
  connectError?: ConnectErrorInfo;
  onConnect: () => void;
  extraActions?: React.ReactNode;
}) {
  if (conn.status === 'connecting') return <PaneState title={`Connecting to ${conn.name}…`} />;
  const connect = (label: string) => (
    <Button variant="filled" size="xs" onClick={onConnect}>
      {label}
    </Button>
  );
  if (conn.status === 'error') {
    return (
      <PaneState
        tone="error"
        title={`Could not connect to ${conn.name}`}
        detail={connectError?.message ?? GENERIC_CONNECT_ERROR}
        actions={
          <>
            {/* A denied macOS keychain stays denied until relaunch, so Retry cannot succeed. */}
            {connectError?.code !== 'KEYCHAIN_BLOCKED' && connect('Retry')}
            {extraActions}
          </>
        }
      />
    );
  }
  if (conn.lostReason) {
    return (
      <PaneState
        tone="error"
        title={`The connection to ${conn.name} was lost`}
        detail={conn.lostReason}
        actions={connect('Reconnect')}
      />
    );
  }
  return <PaneState title={`${conn.name} is not connected.`} actions={connect('Connect')} />;
}

// `key={v-${prefsReady}}`/`key={h-${prefsReady}}` must stay on the PanelGroup elements below — jsdom's no-op ResizeObserver means a relocated key passes silently, but workspace-panel-prefs.spec.tsx pins it by DOM identity.

// `actions` must stay the exact `workspaceActions` reference from Workspace.tsx — workspace-actions-identity.spec.tsx pins it across renders.
export interface PanelBodyCollectionProps {
  tab: CollectionTab;
  meta: CollectionWorkspaceMeta;
  actions: CollectionWorkspaceActions;
  view: CollectionView;
  aggregationState: AggregationTabState;
  schemaState: SchemaTabState;
  suggestionContext: SuggestionContext | null;
  savedRefreshKey: number;
}

export interface PanelBodyProps {
  panelPrefs: ReturnType<typeof useWorkspacePanelPrefs>;
  collectionTabActions: ReturnType<typeof useCollectionTabActions>;
  documentDialogs: ReturnType<typeof useDocumentDialogs>;
  refDrawer: ReferenceDrawerState;
  tabs: WorkspaceTabsState;
  referenceRules: UseReferenceRulesResult;
  shellOpen: boolean;
  setShellOpen: React.Dispatch<React.SetStateAction<boolean>>;
  focusedConnection: ConnectionSummary | null;
  initialLoadPending: boolean;
  anyConnectionOpen: boolean;
  switcherProps: Omit<ConnectionSwitcherProps, 'variant'>;
  /** The navigator's cache and loaders, read by the no-tab canvas. */
  navigatorData: Pick<NavigatorData, 'tree' | 'loadDbs' | 'loadColls'>;
  /** The palette on its Collections scope. */
  onSearchCollections: () => void;
  /** Opens the sample data confirmation (W01 §14.7.1). */
  onAddSampleData: (connectionId: string) => void;
  /** The no-tab canvas created or filled a collection in this database. */
  onDatabaseChanged: (connectionId: string, dbName: string) => void;
  active: WorkspaceTab | null;
  openConnection: (id: string) => void;
  /** The welcome canvas saved a Connection: list it, then connect it. */
  onWelcomeSaved: (id: string) => void;
  activeScript: ScriptTabType | null;
  collection: PanelBodyCollectionProps | null;
  dark: boolean;
  builderPanelRef: React.RefObject<PanelImperativeHandle | null>;
  toggleBuilder: () => void;
  savedScripts: SavedScriptActions;
  /** See `IndexCreateRequest` — scoped to `collection`'s own tab by the caller (`Workspace.tsx`) before it reaches here. */
  structureInitialCreate?: IndexCreateRequest | null;
  onStructureInitialCreateConsumed?: () => void;
  /** Puts a filter in the Documents view, shows it and runs (Live's Open in Documents, W21 §2.2). */
  onShowDocument: (filter: string) => void;
  connectErrors: Record<string, ConnectErrorInfo>;
  /** Loads that replace the query from outside (the palette's saved Open/Run), counted with this pane's own. */
  externalLoadGen?: number;
  /** The Agents tab's page while that tab is in front (X30 §4); it replaces the stored tab's body. */
  agentsView?: React.ReactNode;
}

export function PanelBody({
  externalLoadGen = 0,
  panelPrefs,
  collectionTabActions,
  documentDialogs,
  refDrawer,
  tabs,
  referenceRules,
  shellOpen,
  setShellOpen,
  focusedConnection,
  initialLoadPending,
  anyConnectionOpen,
  switcherProps,
  navigatorData,
  onSearchCollections,
  onAddSampleData,
  onDatabaseChanged,
  active,
  openConnection,
  onWelcomeSaved,
  activeScript,
  savedScripts,
  collection,
  dark,
  builderPanelRef,
  toggleBuilder,
  structureInitialCreate,
  onStructureInitialCreateConsumed,
  onShowDocument,
  connectErrors,
  agentsView = null,
}: PanelBodyProps) {
  const T = themeVars;
  // The Connection the breadcrumb names with no tab in front; the canvas names the same one.
  const recentConnection = mostRecentlyConnected(switcherProps.connections);
  const failedConnection = anyConnectionOpen
    ? null
    : latestFailedConnection(switcherProps.connections, connectErrors);
  // Rows already on screen outlive a dropped connection, with the band saying
  // so. Anywhere else (no rows yet, Structure, a script) a query would only be
  // the first thing to fail, so the pane says it instead.
  const connectionLost =
    focusedConnection?.lostReason &&
    focusedConnection.status !== 'connected' &&
    focusedConnection.status !== 'error' &&
    collection?.view === 'documents' &&
    collection.tab.state.lastRun
      ? {
          reason: focusedConnection.lostReason,
          reconnecting: focusedConnection.status === 'connecting',
          onReconnect: () => openConnection(focusedConnection.id),
        }
      : undefined;
  const { openImport } = useConnectionTransfer();
  // Bumped by every load that replaces the query wholesale: Reset in the
  // builder, a Saved or History load from the Filter Bar row. Lifted here
  // because the two are siblings, and the builder reseeds its tree on it.
  const [ownLoadGen, bumpLoadGen] = React.useReducer((n: number) => n + 1, 0);
  // The Saved list's handlers, stable so the memoized QueryBar is not
  // re-rendered by every pass through here.
  const openSavedInTab = React.useCallback(
    (saved: SavedQuerySummary) => {
      if (saved.kind === 'aggregation') void openSavedPipeline(tabs, saved);
    },
    [tabs],
  );
  // Bound to the tab they were made for, not to the one in front when they are
  // called: a run or a save started here can land after the user has moved on.
  const scriptTabId = activeScript?.id;
  const { patchScriptState } = tabs;
  const patchScript = React.useCallback(
    (patch: Partial<ScriptTabState>) => {
      if (scriptTabId) patchScriptState(scriptTabId, patch);
    },
    [scriptTabId, patchScriptState],
  );
  const renameSavedPipelines = React.useCallback(
    (saved: SavedQuerySummary, name: string) => renameOpenPipelines(tabs, saved.id, name),
    [tabs],
  );
  const unlinkSavedPipelines = React.useCallback(
    (saved: SavedQuerySummary) => unlinkOpenPipelines(tabs, saved.id),
    [tabs],
  );
  // The header sits above every view, so it never remounts: it re-reads its
  // counts after a document write and after Structure changes an index. Not on
  // a view switch: each read is a server-side stats aggregation. An Aggregation
  // `$out`/`$merge` into this collection leaves them stale until the next write.
  // ponytail: no cheap "pipeline wrote here" signal exists; add one if that matters.
  const [structureChanges, bumpStructureChanges] = React.useReducer((n: number) => n + 1, 0);
  const loadGen = ownLoadGen + externalLoadGen;
  const {
    prefsReady,
    refDrawerWidth, setRefDrawerWidth, commitRefDrawerWidth,
    innerHSplit, innerHSplitStored, commitInnerHSplit,
    shellSplit, commitShellSplit,
    builderCollapsed,
    onePanelOnly,
  } = panelPrefs;
  const {
    selectActiveView,
    clearActiveFilter,
    handleColumnResize,
    handleRowExpand,
    handleSortField,
    patchAggregation,
    patchSchema,
    patchLive,
  } = collectionTabActions;
  const { setDeleteSelected } = documentDialogs;
  // The builder only acts on Documents. Elsewhere its panel shuts to the rail
  // without writing the saved pref, so Documents gets it back at its own width.
  const onDocuments = collection?.view === 'documents';
  const builderShut = builderCollapsed || !onDocuments;

  // The Inspector (W05 §9.7): which tab shows, and what Plan explains. The
  // plan belongs to the tab it was asked for, so another tab never shows it.
  const [inspectorTab, setInspectorTab] = React.useState<InspectorTab>('filter');
  const [planRequest, setPlanRequest] = React.useState<PlanRequest | null>(null);
  const collectionTabId = collection?.tab.id;
  const expandInspector = collection?.actions.expandBuilder;
  const openPlan = React.useCallback<NonNullable<CollectionWorkspaceActions['openPlan']>>(
    (request) => {
      if (!collectionTabId) return;
      setPlanRequest((prev) => ({ ...request, tabId: collectionTabId, seq: (prev?.seq ?? 0) + 1 }));
      setInspectorTab('plan');
      expandInspector?.();
    },
    [collectionTabId, expandInspector],
  );
  // Closed, it opens on Filter again, whichever tab it was last on.
  const [wasCollapsed, setWasCollapsed] = React.useState(builderCollapsed);
  if (wasCollapsed !== builderCollapsed) {
    setWasCollapsed(builderCollapsed);
    if (builderCollapsed) setInspectorTab('filter');
  }
  const plan = planRequest?.tabId === collectionTabId ? planRequest : null;
  const shownInspectorTab: InspectorTab = plan ? inspectorTab : 'filter';
  const providerActions = React.useMemo(
    () => (collection ? { ...collection.actions, openPlan } : null),
    [collection?.actions, openPlan], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const {
    refStack, setRefStack,
    refDrawerPinned, setRefDrawerPinned,
    setRefEditorOpen,
    handleRefHover, handleRefHoverLeave, handleRefOpen,
  } = refDrawer;

  // ⌘/Ctrl+Enter runs from anywhere in the Documents view: the query
  // bar, a result row (where focus stays after dragging a field into the
  // drawer), the drawer. Bound once on the panel group rather than per
  // input; QueryBar supplies the action, and only mounts in the Documents
  // view, so an empty ref means another view that owns its own ⌘↵
  // (Aggregation) or has no Run (Structure). A dialog keeps its own ⌘↵ —
  // same rule as ⌘B in Workspace.tsx; React bubbles portal events here too.
  const runShortcutRef = React.useRef<(() => void) | null>(null);
  const builderDividerUsed = React.useRef(false);
  // A view switch shuts or restores the drawer programmatically: whatever the
  // divider flag held before it is not a choice about that layout.
  React.useEffect(() => {
    builderDividerUsed.current = false;
  }, [collection?.view]);
  // W01 §14.11: ⌘↓ moves from the filter into the rows, Esc from the rows back.
  // The view's root is the one tab stop of its widget, so focusing it lands on
  // the first row; a dialog (whose events bubble here through its portal) and
  // a field being edited in a row keep their own keys.
  const handleResultsLoop = (e: React.KeyboardEvent<HTMLElement>) => {
    if (!onDocuments || e.defaultPrevented) return;
    const target = e.target instanceof Element ? e.target : null;
    if (!target || target.closest('[role="dialog"], [role="alertdialog"]')) return;
    const viewRoot = '[role="tree"][aria-label="Documents"], [role="grid"][aria-label="Documents"]';
    if (e.key === 'ArrowDown' && (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey) {
      const root = e.currentTarget.querySelector<HTMLElement>(viewRoot);
      if (!root) return;
      e.preventDefault();
      root.focus();
    } else if (
      e.key === 'Escape' &&
      !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey &&
      target.closest(viewRoot) &&
      !target.closest('input, textarea, select, [contenteditable="true"]')
    ) {
      e.preventDefault();
      document.getElementById('query-bar-filter')?.focus();
    }
  };
  const handleRunShortcut = (e: React.KeyboardEvent) => {
    if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey) return;
    if (e.target instanceof Element && e.target.closest('[role="dialog"], [role="alertdialog"]')) {
      return;
    }
    const run = runShortcutRef.current;
    if (!run) return;
    // Also stops a focused Run button's native Enter activation from running twice.
    e.preventDefault();
    run();
  };
  const handlePanelKeys = (e: React.KeyboardEvent<HTMLElement>) => {
    handleRunShortcut(e);
    handleResultsLoop(e);
  };

  return (
    <AppShell.Main
      style={{
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
        minHeight: 0,
        minWidth: 0,
      }}
    >
      <PanelGroup
        key={`v-${String(prefsReady)}`}
        orientation="vertical"
        style={{ flex: 1, overflow: 'hidden' }}
        onLayoutChanged={(layout) => {
          if (!shellOpen || !focusedConnection) return;
          const shellPct = layout['v-shell'];
          if (shellPct === undefined) return;
          commitShellSplit(shellPct);
        }}
      >
        <Panel
          id="v-main"
          defaultSize={asPercent(shellOpen && focusedConnection ? 100 - shellSplit : 100)}
          minSize={asPercent(30)}
          style={{ display: 'flex', flexDirection: 'column', overflow: 'hidden', minWidth: 0 }}
        >
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden', minWidth: 0 }}>
        {initialLoadPending || tabs.loading ? (
          <CenteredPane>
            <span>Loading workspace…</span>
          </CenteredPane>
        ) : switcherProps.connections.length === 0 ? (
          // Nothing saved: no workbench to show, so the pane is the way in.
          <WelcomeCanvas
            onSaved={onWelcomeSaved}
            onEnterManually={() => switcherProps.onAdd?.()}
            onImport={openImport}
          />
        ) : agentsView ? (
          // Before the no-tab canvases: the Agents tab shows with no stored tab open too.
          agentsView
        ) : tabs.tabs.length === 0 && failedConnection ? (
          <ConnectionPane
            conn={failedConnection}
            connectError={ownGet(connectErrors, failedConnection.id)}
            onConnect={() => openConnection(failedConnection.id)}
            extraActions={<ConnectionSwitcher {...switcherProps} variant="cta" />}
          />
        ) : tabs.tabs.length === 0 && recentConnection ? (
          <ConnectedCanvas
            key={recentConnection.id}
            connection={recentConnection}
            cache={ownGet(navigatorData.tree.caches, recentConnection.id)}
            loadDbs={(id) => void navigatorData.loadDbs(id)}
            loadColls={(id, db, opts) => void navigatorData.loadColls(id, db, opts)}
            onOpen={(input) => void tabs.openCollection({ ...input, reuseExisting: true })}
            onSearch={onSearchCollections}
            onAddSampleData={() => onAddSampleData(recentConnection.id)}
            onDatabaseChanged={(dbName) => onDatabaseChanged(recentConnection.id, dbName)}
          />
        ) : tabs.tabs.length === 0 ? (
          <CenteredPane>
            <div style={{ textAlign: 'center', maxWidth: 320 }}>
              <div style={{ color: T.textMuted, marginBottom: 12 }}>
                No connection is open. Select one to get started.
              </div>
              <ConnectionSwitcher {...switcherProps} variant="cta" />
            </div>
          </CenteredPane>
        ) : active?.kind === 'server' ? (
          // Before the dormant pane: a server tab's Overview is where a dormant Connection reconnects.
          <ServerTab
            tab={active}
            connection={switcherProps.connections.find((c) => c.id === active.connectionId) ?? null}
            onSection={(id, section) => tabs.patchServerState(id, { section })}
            onDelete={switcherProps.onDelete}
            onDisconnect={switcherProps.onDisconnect}
            onClose={(id) => void closeTabGuarded(tabs, id)}
          />
        ) : active && isKnownNotConnected(focusedConnection) && !connectionLost ? (
          // Never render the result grid off a stale cache while the tab's own connection is dormant.
          <ConnectionPane
            conn={focusedConnection!}
            connectError={ownGet(connectErrors, active.connectionId)}
            onConnect={() => openConnection(active.connectionId)}
          />
        ) : activeScript ? (
          <ScriptTab
            tab={activeScript}
            defaultDb={focusedConnection?.defaultDb}
            connectionName={focusedConnection?.name}
            onPatch={patchScript}
            savedScripts={savedScripts}
          />
        ) : collection ? (
            // Off Documents the builder shuts to its rail but stays mounted (hidden),
            // so its drafts and filter undo history survive the round trip.
            <CollectionWorkspaceProvider
              state={collection.tab.state}
              actions={providerActions ?? collection.actions}
              meta={collection.meta}
            >
              <Tabs
                value={collection.view}
                onChange={(v) => {
                  if (v) selectActiveView(v as CollectionView);
                }}
                keepMounted={false}
                variant="unstyled"
                id="collection-view"
                style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}
              >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  height: 34,
                  background: T.surfaceRaised,
                  borderBottom: `1px solid ${T.border}`,
                  flexShrink: 0,
                  minWidth: 0,
                }}
              >
                <SubTabStrip active={collection.view} tabId={collection.tab.id} />
                <CollectionHeader
                  connectionId={collection.tab.connectionId}
                  dbName={collection.tab.dbName}
                  collection={collection.tab.collection}
                  // Both counters only grow, so their sum moves whenever either does.
                  refreshSignal={documentDialogs.writeVersion + structureChanges}
                />
              </div>
              <PanelGroup
                key={`h-${String(prefsReady)}`}
                orientation="horizontal"
                style={{ flex: 1, overflow: 'hidden' }}
                onKeyDown={handlePanelKeys}
                onLayoutChanged={(layout) => {
                  // Only the divider is a choice to store. Layouts also change when a
                  // window crosses the one-panel width, and the drawer passes through
                  // its minimum on the way back to the stored width.
                  const fromDivider = builderDividerUsed.current;
                  builderDividerUsed.current = false;
                  const builderPct = layout['h-builder'];
                  // The drawer's width while the window is narrow is ours, too.
                  if (!fromDivider || onePanelOnly || !isUserChosenBuilderSplit(builderPct)) return;
                  commitInnerHSplit(builderPct);
                }}
              >
                <Panel
                  id="h-result"
                  defaultSize={builderShut ? undefined : asPercent(100 - innerHSplit)}
                  // A plain number is pixels: enough for the toolbar on two rows.
                  minSize={320}
                  style={{ display: 'flex', flexDirection: 'column', overflow: 'hidden', minWidth: 0 }}
                >
                  {/* Positioned: the selection pill floats at the bottom centre of this canvas. */}
                  <Tabs.Panel value="documents" style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, minWidth: 0, position: 'relative' }}>
                    <>
                      <QueryBar
                        suggestionContext={collection.suggestionContext}
                        runShortcutRef={runShortcutRef}
                        savedRefreshKey={collection.savedRefreshKey}
                        onLoaded={bumpLoadGen}
                        onOpenInTab={openSavedInTab}
                        onSavedRenamed={renameSavedPipelines}
                        onSavedDeleted={unlinkSavedPipelines}
                        builderOpen={!builderCollapsed}
                        onToggleBuilder={toggleBuilder}
                      />
                      <ResultViewer>
                        <ResultViewer.Pagination
                          references={{ count: referenceRules.rules.length, onOpen: () => setRefEditorOpen(true) }}
                        />
                        <ResultViewer.SelectionBar
                          onDeleteSelected={setDeleteSelected}
                          connectionLost={connectionLost}
                        />
                        <div style={{ flex: 1, display: 'flex', overflow: 'hidden' }}>
                          <ResultViewer.Body
                            onClearFilter={clearActiveFilter}
                            onQueryReplaced={bumpLoadGen}
                            onColumnResize={handleColumnResize}
                            onRowExpand={handleRowExpand}
                            onSortField={handleSortField}
                            refsByField={referenceRules.byField}
                            onRefHover={handleRefHover}
                            onRefHoverLeave={handleRefHoverLeave}
                            onRefOpen={handleRefOpen}
                          />
                          {refStack.length > 0 && (
                            <>
                              <ResizeHandle
                                edge="right"
                                value={refDrawerWidth}
                                min={160}
                                max={560}
                                onChange={setRefDrawerWidth}
                                onCommit={commitRefDrawerWidth}
                                ariaLabel="Resize reference drawer"
                              />
                              <ReferenceDrawer
                                stack={refStack}
                                connectionId={collection.tab.connectionId}
                                pinned={refDrawerPinned}
                                width={refDrawerWidth}
                                onPush={(frame) => setRefStack((prev) => [...prev, frame])}
                                onPop={() => setRefStack((prev) => prev.slice(0, -1))}
                                onClose={() => {
                                  setRefStack([]);
                                  setRefDrawerPinned(false);
                                }}
                                onTogglePin={() => setRefDrawerPinned((p) => !p)}
                              />
                            </>
                          )}
                        </div>
                      </ResultViewer>
                    </>
                  </Tabs.Panel>
                  <Tabs.Panel value="aggregation" style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, minWidth: 0 }}>
                    <AggregationTab
                      connectionId={collection.tab.connectionId}
                      dbName={collection.tab.dbName}
                      collection={collection.tab.collection}
                      state={collection.aggregationState}
                      darkMode={dark}
                      sourceCount={null}
                      onPatch={patchAggregation}
                      tabId={collection.tab.id}
                    />
                  </Tabs.Panel>
                  <Tabs.Panel value="structure" style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, minWidth: 0 }}>
                    <StructureViewConnected
                      tabId={collection.tab.id}
                      connectionId={collection.tab.connectionId}
                      dbName={collection.tab.dbName}
                      collection={collection.tab.collection}
                      state={collection.schemaState}
                      onPatch={patchSchema}
                      initialCreate={structureInitialCreate}
                      onInitialCreateConsumed={onStructureInitialCreateConsumed}
                      onChanged={bumpStructureChanges}
                      readOnly={focusedConnection?.readOnly ?? false}
                    />
                  </Tabs.Panel>
                  <Tabs.Panel value="live" style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, minWidth: 0 }}>
                    {/* Keyed: two tabs share nothing here but the store. */}
                    <LiveView key={collection.tab.id} tab={collection.tab} onPatch={patchLive} onShowDocument={onShowDocument} />
                  </Tabs.Panel>
                </Panel>
                <PanelResizeHandle
                  style={{
                    width: 4,
                    flexShrink: 0,
                    cursor: 'col-resize',
                    position: 'relative',
                    zIndex: 2,
                  }}
                  aria-label="Resize inspector"
                  // A drag off Documents would open a panel whose builder is hidden.
                  disabled={!onDocuments}
                  // Only a live divider is a choice: off Documents a stray press would
                  // mark the restore on return as the user's split.
                  onPointerDown={() => {
                    if (onDocuments) builderDividerUsed.current = true;
                  }}
                  // Capture: the library resizes in its own listener on this element,
                  // which runs before a bubbling React handler would.
                  onKeyDownCapture={(e) => {
                    if (onDocuments && e.key !== 'Tab') builderDividerUsed.current = true;
                  }}
                />
                <Panel
                  id="h-builder"
                  panelRef={builderPanelRef}
                  defaultSize={
                    builderShut
                      ? BUILDER_COLLAPSED_PX
                      : innerHSplitStored
                        ? asPercent(innerHSplit)
                        : BUILDER_DEFAULT_PX
                  }
                  // Pixels (W05 §9.7): 320 to 640, whatever the window.
                  minSize={onePanelOnly ? ONE_PANEL_BUILDER_PX : BUILDER_MIN_PX}
                  maxSize={onePanelOnly ? undefined : BUILDER_MAX_PX}
                  // Only once the toggle has asked for it: while open, a drag stops at
                  // the minimum. Otherwise it could collapse the panel without
                  // `builderCollapsed` knowing, leaving no way to reopen it. Workspace's
                  // sync effect does the collapse, a frame after this prop turns on.
                  // Off Documents the panel shuts too, without touching the pref.
                  collapsible={builderShut}
                  collapsedSize={BUILDER_COLLAPSED_PX}
                  style={{ overflow: 'visible' }}
                >
                  {builderCollapsed ? (
                    <div
                      style={{
                        height: '100%',
                        borderLeft: `1px solid ${T.border}`,
                        background: T.surface,
                      }}
                    />
                  ) : (
                    <div
                      style={{
                        position: 'relative',
                        height: '100%',
                        // Off Documents the panel is the bare rail: drawn like the collapsed one.
                        ...(onDocuments ? null : { borderLeft: `1px solid ${T.border}`, background: T.surface }),
                      }}
                    >
                      {/* Hidden, not unmounted, off Documents: see builderShut. */}
                      <div style={{ height: '100%', display: onDocuments ? undefined : 'none' }}>
                        <Inspector
                          tab={shownInspectorTab}
                          onTabChange={(next) => {
                            if (next === 'plan' && !plan) openPlan({ verbosity: 'queryPlanner' });
                            else setInspectorTab(next);
                          }}
                          onClose={toggleBuilder}
                          plan={plan}
                        >
                          <BuilderPane
                            loadGen={loadGen}
                            onLoaded={bumpLoadGen}
                            onOpenAsPipeline={(stages) => {
                              tabs
                                .openAggregation({
                                  connectionId: collection.tab.connectionId,
                                  dbName: collection.tab.dbName,
                                  collection: collection.tab.collection,
                                  initialState: { stages, activeStageId: null, dirty: true },
                                })
                                .catch((e: unknown) =>
                                  notify.error(getErrorMessage(e, String(e)), {
                                    title: 'Could not open the pipeline',
                                  }),
                                );
                            }}
                          />
                        </Inspector>
                      </div>
                    </div>
                  )}
                </Panel>
              </PanelGroup>
              </Tabs>
            </CollectionWorkspaceProvider>
          ) : (
            <div
              style={{
                flex: 1,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: T.textMuted,
                fontSize: T.fsMd,
              }}
            >
              Select a collection to query.
            </div>
          )}
      </div>
        </Panel>
        {shellOpen && focusedConnection && (
          <>
            <PanelResizeHandle
              style={{
                height: 4,
                flexShrink: 0,
                cursor: 'row-resize',
                position: 'relative',
                zIndex: 2,
              }}
              aria-label="Resize shell pane"
            />
            <Panel
              id="v-shell"
              defaultSize={asPercent(shellSplit)}
              minSize={asPercent(10)}
              style={{ overflow: 'hidden' }}
            >
              <MongoShellPane
                connectionId={focusedConnection.id}
                connectionName={focusedConnection.name}
                dbName={shellDbName(active)}
                onClose={() => setShellOpen(false)}
              />
            </Panel>
          </>
        )}
      </PanelGroup>
    </AppShell.Main>
  );
}
