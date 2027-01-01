import React from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { DarkCtx, useTheme } from '../ThemeContext';
import { themeVars } from '../theme/themeVars';
import { AppShell } from '@mantine/core';
import { type PanelImperativeHandle } from 'react-resizable-panels';
import { useWorkspaceTabs } from '../state/workspaceTabs';
import { reopenClosedTab } from './Workspace/reopenClosedTab';
import { useConnections, isConnectionActive, isKnownNotConnected, markConnectionUsed } from '../state/connections';
import { setFocusedConnectionId as publishFocusedConnectionId } from '../state/focusedConnection';
import { publishPaletteCollections } from '../state/paletteCollections';
import { isSweepPending, sweepConnectionId } from './Workspace/collectionSweep';
import { api, getErrorMessage, isIpcError, mayHaveWritten } from '../api/atelier';
import { logFailure } from '../utils/rendererLog';
import { notify } from '../theme/notifications';
import { ejsonParse, isPlainDocument } from '../utils/ejson';
import { buildUpdateRequest, setAtSegments } from './Workspace/documentDiff';
import { copyToClipboard } from '../utils/clipboard';
import { CODE_LANGS } from '../utils/driverCode';
import { copyQueryAsCode } from './Workspace/copyQueryCode';
import { BUILDER_DEFAULT_PX } from './Workspace/panelSizes';
import { ONE_PANEL_BUILDER_PX } from './Workspace/sidePanels';
import type { CollectionView, FirstStepId, SavedQuerySummary, ServerSection, WorkspaceTab } from '@shared/types';
import { DEFAULT_AGGREGATION_TAB_STATE, DEFAULT_SCHEMA_TAB_STATE } from '@shared/defaults';
import { useReferenceRules } from '../features/references/useReferenceRules';
import { useReferenceDrawer } from './Workspace/useReferenceDrawer';
import { groupTabsByConnection } from './Workspace/tabGroups';
import {
  type CollectionWorkspaceActions,
  type CollectionWorkspaceMeta,
  type UpdateFieldOutcome,
} from './Workspace/context';
import { useQueryRunner } from './Workspace/useQueryRunner';
import { recordFilterStep } from './Workspace/filterStep';
import { parsePastedObjectId } from '../commands/pastedId';
import type { RunnerTarget } from './Workspace/useQueryRunner';
import { forgetUndo, registerCollectionRerun, registerTabRetarget, rerunCollection, type UndoTarget } from './Workspace/undoStore';
import { notifyCollectionChanged } from '../state/collectionChanges';
import { useWorkspacePanelPrefs } from './Workspace/useWorkspacePanelPrefs';
import { useNavigatorData, useNavigatorStatusSync } from './Workspace/useNavigatorData';
import { ownGet } from '../utils/ownProperty';
import { AddSampleDataDialog } from '../features/sampleData/AddSampleDataDialog';
import { SAMPLE_DB } from '../features/sampleData/sampleDataset';
import { mostRecentlyConnected } from './Workspace/locationModel';
import type { DbInfo } from '@shared/ipc';
import { useConnectionDialogs } from './Workspace/useConnectionDialogs';
import { useDocumentDialogs } from './Workspace/useDocumentDialogs';
import { isViewCollection } from './Workspace/isViewCollection';
import { offerUndo } from './Workspace/offerUndo';
import { useCollectionTabActions } from './Workspace/useCollectionTabActions';
import { DialogStack } from './Workspace/DialogStack';
import { ShellSection } from './Workspace/ShellSection';
import { PanelBody, type PanelBodyCollectionProps } from './Workspace/PanelBody';
import { StatusBar } from './Workspace/StatusBar';
import type { IndexCreateRequest } from './IndexesTab';
import { useSettings } from './SettingsContext';
import { useRegisterCommands } from '../commands/useRegisterCommands';
import { useRegisterObjects } from '../commands/useRegisterObjects';
import type { PaletteObject } from '../commands/types';
import { collectionObject } from './Workspace/collectionObject';
import { databaseObject, savedObject, tabObject } from './Workspace/paletteObjects';
import { retainLiveFeeds } from './Workspace/Live/liveFeedStore';
import { retainSchemaValues } from './Workspace/schemaValueStore';
import { activateTab, closeTabGuarded, tabLabel } from './Workspace/tabActions';
import {
  confirmDeleteSaved,
  openSavedPipeline,
  openSavedScript,
  renameOpenScript,
  unlinkOpenPipelines,
  unlinkOpenScript,
} from './Workspace/savedActions';
import type { SavedScriptActions } from './Workspace/ScriptSaveControls';
import { scriptUnsaved } from '../state/savedScript';
import { requestFilter, requestSavedRename, requestTab, type FilterRequest } from './Workspace/tabRequest';
import { hydrateFindPayload, type LegacySavedFindPayload } from './Workspace/legacyBuilder';
import { usePaletteOpen } from '../commands/paletteOpenState';
import type { NavigatorDialogRequest, NavigatorRevealInput } from './Workspace/DbCollectionNavigator';
import { useLatest } from '../commands/useLatest';
import { usePaletteApi } from '../commands/CommandPalette';
import { HINTS_SUPPRESSED, useFeatureHint } from '../hints/useFeatureHint';
import { useHints } from '../hints/HintsContext';
import { focusNavigator } from './Workspace/focusNavigator';
import { useFirstSteps } from '../features/firstSteps/FirstStepsContext';
import { FIRST_STEPS } from '../features/firstSteps/steps';
import { FeatureHint } from '../hints/FeatureHint';
import { useAgentAccessRead } from '../features/agentAccess/useAgentAccessState';
import { useSidebarMode, type SidebarMode } from '../features/agents/useSidebarMode';
import type { CollectionTarget } from '../features/agents/collectionLinks';
import { useAgentsTab } from '../features/agents/useAgentsTab';
import { useNow } from '../features/agents/useNow';
import { agentsBreadcrumb, agentsTabLabel, agentsTabShortLabel, HOME_PAGE, needsYouOnScreen, type AgentsPage } from '../features/agents/agentsPage';
import { AGENTS_TAB_ID, nthTab, steppedTab, stripOrder } from '../features/agents/tabOrder';
import { needsYouCount } from '../features/agents/needsYou';
import { onAgentsPageRequest, takeAgentsPageRequest } from '../features/agents/agentsNav';
import { AgentsSidebar } from '../features/agents/AgentsSidebar';
import { AgentsTab } from '../features/agents/AgentsTab';
import { AgentToastStack } from '../features/agents/AgentToastStack';
import { useStoredTabsFront } from '../features/agents/useStoredTabsFront';
import { useConnectionActivity } from '../features/agents/useConnectionActivity';
import { useAgentReading } from '../features/agents/useAgentReading';
import { agentsStatusText } from '../features/agents/homeModel';
import { readOpenProposals, useOpenProposals, useProposalSync } from '../features/agents/proposalStore';
import { landAppLink, type AppLinkLanding } from '../features/appLinks/landAppLink';
import { useNoteProposalSync, useOpenNoteProposals } from '../features/agents/noteProposalStore';
import { useUnreviewedNotesSync } from '../features/agents/unreviewedNotesStore';
import { findSeedPayload, type QuerySeed } from '../features/agents/activityRow';
import { consumeLaunchRestore, isLaunchRestoreConsumed, readLaunchTabCount, settleRestoreHint } from '../hints/launchRestore';
import { queryRunKey } from '../utils/queryRunKey';
import { looksLikeForeignIdField } from '../utils/foreignIdField';
import {
  compileFindOptions,
  currentFilterJson,
  effectivePageLimit,
  findProblem,
  isDefaultQueryState,
} from './Workspace/builder';
import type { SuggestionContext } from '../features/fieldSuggestions/types';
import { getStructureEntries, invalidateSampleSchemaCache } from '../features/fieldSuggestions/sources/sampleSchemaSource';
import { useTimeZone } from '../state/timeZone';

const OK: UpdateFieldOutcome = { ok: true };
/** Collection listings the palette sweep keeps in flight at once. */
const SWEEP_CONCURRENCY = 4;

function WorkspaceInner() {
  const T = themeVars;
  const navigate = useNavigate();
  const location = useLocation();
  // Agents mode (X30 §2–§4): the sidebar's mode, and the one renderer-only Agents tab.
  const [sidebarMode, setSidebarMode] = useSidebarMode();
  const agentsTab = useAgentsTab();
  // The Agents tab's label says "today" or a date; a day word needs no finer clock than this.
  const agentsNow = useNow(5 * 60_000);
  const agentsFocused = agentsTab.open && agentsTab.focused;
  const tabs = useStoredTabsFront(useWorkspaceTabs(), agentsTab.unfocus);
  const {
    connections,
    loading: connectionsLoading,
    refresh: refreshConnections,
    removeLocal: removeConnectionLocal,
  } = useConnections();
  const { dark } = useWorkspaceThemeBridge();
  const [newTabOpen, setNewTabOpen] = React.useState(false);

  const panelPrefs = useWorkspacePanelPrefs();
  // The navigator's tree, owned here: it outlives a collapsed sidebar and the
  // palette's namespace commands read the same cache.
  const navigatorData = useNavigatorData();
  // A Connection that came back after a disconnect: its cached databases and
  // collections predate the gap, so the palette's next sweep of it re-lists
  // them all.
  const reconnectedRef = React.useRef(new Set<string>());
  const [reconnects, setReconnects] = React.useState(0);
  const onNavigatorReconnect = React.useCallback((id: string) => {
    reconnectedRef.current.add(id);
    setReconnects((n) => n + 1);
  }, []);
  useNavigatorStatusSync(navigatorData, onNavigatorReconnect);
  const {
    prefsReady,
    connectOnLaunch,
    leftWidth,
    innerHSplit,
    onePanelOnly,
    sidebarCollapsed,
    builderCollapsed, commitBuilderCollapsed,
  } = panelPrefs;
  const [shellOpen, setShellOpen] = React.useState(false);
  const builderPanelRef = React.useRef<PanelImperativeHandle>(null);
  const [savedRefreshKey, setSavedRefreshKey] = React.useState(0);
  const [queryBarSaveOpen, setQueryBarSaveOpen] = React.useState(false);
  const settings = useSettings();
  const palette = usePaletteApi();

  // While the Agents tab is in front no stored tab is shown, though `tabs.activeId` keeps its id:
  // every shortcut, pane and status that follows the shown tab reads nothing.
  const storedActive = tabs.tabs.find((t) => t.id === tabs.activeId) ?? null;
  const active = agentsFocused ? null : storedActive;
  const activeCollection = active?.kind === 'collection' ? active : null;
  const activeScript = active?.kind === 'script' ? active : null;
  const activeView: CollectionView =
    activeCollection?.state.activeView ?? 'documents';

  // `resize()` treats a number as pixels and a string as a percentage —
  // `resize(26)` is 26px, not 26%. `expand()` alone reopens at the collapsed
  // 4% rail, so the width is set explicitly from the stored split after.
  const panelPrefsRef = useLatest(panelPrefs);
  const innerHSplitRef = useLatest(innerHSplit);
  const innerHSplitStoredRef = useLatest(panelPrefs.innerHSplitStored);
  const restoreBuilderWidth = React.useCallback(() => {
    const handle = builderPanelRef.current;
    if (!handle) return;
    handle.expand();
    if (onePanelOnly) {
      handle.resize(ONE_PANEL_BUILDER_PX);
      return;
    }
    if (!innerHSplitStoredRef.current) {
      handle.resize(BUILDER_DEFAULT_PX);
      return;
    }
    // The panel's own pixel bounds clamp a split the window is too narrow or wide for.
    handle.resize(`${innerHSplitRef.current}%`);
  }, [innerHSplitRef, innerHSplitStoredRef, onePanelOnly]);

  const toggleBuilder = React.useCallback(() => {
    const next = !builderCollapsed;
    commitBuilderCollapsed(next);
    if (next) builderPanelRef.current?.collapse();
    else restoreBuilderWidth();
  }, [builderCollapsed, commitBuilderCollapsed, restoreBuilderWidth]);

  // A window crossing the one-panel width, or the navigator opening while it is
  // narrow, changes the drawer without going through the toggle above. Crossing
  // back also has to put the stored width back, not just the open state. On the
  // next frame: the navigator changes width in this same commit, and a size set
  // before the panel group has measured that would be taken against its old width.
  // Leaving Documents shuts the drawer the same way, without writing the pref, so
  // coming back restores it at its stored width (PanelBody keeps it mounted).
  const builderShut = builderCollapsed || activeView !== 'documents';
  const builderSyncedOnce = React.useRef(false);
  React.useEffect(() => {
    if (!builderSyncedOnce.current) {
      builderSyncedOnce.current = true;
      return undefined;
    }
    const frame = requestAnimationFrame(() => {
      if (builderShut) builderPanelRef.current?.collapse();
      else restoreBuilderWidth();
    });
    return () => cancelAnimationFrame(frame);
  }, [builderShut, restoreBuilderWidth]);

  // Expands the pane first — when collapsed, BuilderPane isn't mounted, so a
  // patch targeting it would silently land in persisted state only.
  const builderCollapsedRef = useLatest(builderCollapsed);
  const expandBuilder = React.useCallback(() => {
    if (!builderCollapsedRef.current) return;
    commitBuilderCollapsed(false);
    restoreBuilderWidth();
  }, [builderCollapsedRef, commitBuilderCollapsed, restoreBuilderWidth]);

  // Moves focus to the Inspector's selected tab on open, or back to the
  // Builder button on close — a flag+effect because BuilderPane isn't mounted
  // while collapsed, so there's nothing to focus until the next render.
  const moveFocusOnBuilderToggle = React.useRef(false);
  React.useEffect(() => {
    if (!moveFocusOnBuilderToggle.current) return;
    moveFocusOnBuilderToggle.current = false;
    if (builderCollapsed) {
      document.querySelector<HTMLElement>('[data-builder-toggle]')?.focus();
      return;
    }
    const selectedTab = document.querySelector<HTMLElement>(
      '[aria-label="Inspector view"] [role="tab"][aria-selected="true"]',
    );
    selectedTab?.focus();
  }, [builderCollapsed]);

  const toggleBuilderWithFocus = React.useCallback(() => {
    moveFocusOnBuilderToggle.current = true;
    toggleBuilder();
  }, [toggleBuilder]);

  const aggregationState =
    activeCollection?.state.aggregation ?? DEFAULT_AGGREGATION_TAB_STATE;
  const schemaState = activeCollection?.state.schema ?? DEFAULT_SCHEMA_TAB_STATE;
  // The active tab's own Connection — null with no tab open, not a gap to paper over.
  const focusedConnection = active
    ? connections.find((c) => c.id === active.connectionId) ?? null
    : null;

  // Gates the main pane's loading state until both the prefs read and the
  // initial Connections fetch have settled.
  const initialLoadPending = !prefsReady || connectionsLoading;
  const openConnections = connections.filter((c) => c.status === 'connected');
  const openConnectionsKey = openConnections.map((c) => `${c.id}\u0000${c.name}`).join('\u0001');
  const anyConnectionOpen = openConnections.length > 0;
  // "New script"/new-tab picker need a Connection with no tab open to name one;
  // fall back to the sole open Connection when unambiguous, else stay inert.
  const soleOpenConnectionId = openConnections.length === 1 ? openConnections[0]!.id : null;
  const scratchConnectionId = focusedConnection?.id ?? soleOpenConnectionId;

  // Mirrors to the module-level store so PaletteContext (mounted above
  // <Routes>) can read it once the URL no longer carries a connection :id.
  const focusedConnectionId = focusedConnection?.id ?? null;
  React.useEffect(() => {
    publishFocusedConnectionId(focusedConnectionId);
  }, [focusedConnectionId]);
  // Reset only on unmount, not on every id change (which a bare cleanup would do).
  React.useEffect(() => () => publishFocusedConnectionId(null), []);

  // Dirty pipelines, for the quit question. Keyed on the count, so an edit
  // that leaves it unchanged sends nothing. Nothing is sent before the tabs
  // have loaded, or when they failed to: the empty list then is not a count,
  // and a 0 would overwrite the last real report. No reset on unmount: the
  // tabs outlive this page, and quitting from elsewhere still loses them when
  // they are not restored at launch (main decides that).
  const tabsKnown = !tabs.loading && tabs.error === null;
  const dirtyPipelineCount = tabs.tabs.filter(
    (t) => t.kind === 'collection' && t.state.aggregation?.dirty,
  ).length;
  React.useEffect(() => {
    if (!tabsKnown) return;
    api.app
      .setUnsavedWork({ source: 'pipelines', count: dirtyPipelineCount })
      .catch((err) => logFailure('reporting unsaved pipelines', err));
  }, [tabsKnown, dirtyPipelineCount]);

  const referenceRules = useReferenceRules(
    activeCollection?.connectionId ?? null,
    activeCollection?.dbName ?? null,
    activeCollection?.collection ?? null,
  );

  const {
    refStack,
    setRefStack,
    refDrawerPinned,
    setRefDrawerPinned,
    refEditorOpen,
    setRefEditorOpen,
    refHover,
    handleRefHover,
    handleRefHoverLeave,
    handleRefOpen,
  } = useReferenceDrawer(
    tabs.activeId,
    tabs.tabs,
    tabs.patchCollectionState,
    activeCollection?.id ?? null,
  );

  const hints = useHints();
  const { complete: completeFirstStep } = useFirstSteps();

  const lastRunDocs = activeCollection?.state.lastRun?.documents;
  const refsConfigureWhen = React.useMemo(() => {
    if (!lastRunDocs || lastRunDocs.length === 0) return false;
    // Unless the rules were read, none in hand does not mean none configured.
    if (!referenceRules.loaded || referenceRules.error !== null || referenceRules.rules.length > 0) return false;
    return lastRunDocs.slice(0, 25).some(
      (doc) =>
        typeof doc === 'object' &&
        doc !== null &&
        !Array.isArray(doc) &&
        Object.keys(doc as Record<string, unknown>).some(looksLikeForeignIdField),
    );
  }, [lastRunDocs, referenceRules.loaded, referenceRules.error, referenceRules.rules.length]);
  // Where a hint asked for from First steps has its anchor: an open collection on screen, on its own view.
  const collectionOnScreen = activeCollection !== null && !isKnownNotConnected(focusedConnection);
  const documentsOnScreen = collectionOnScreen && activeView === 'documents';
  const refsConfigureHint = useFeatureHint('refs.configure', refsConfigureWhen, documentsOnScreen);
  const aggregationPreviewHint = useFeatureHint('aggregation.preview', false, collectionOnScreen);

  // Saved vs Dormant isn't a `status` distinction — it's whether any tab is
  // still open on the Connection, which only this component tracks.
  const connectionsWithTabs = React.useMemo(
    () => new Set(tabs.tabs.map((t) => t.connectionId)),
    [tabs.tabs],
  );

  const tabSwitchCount = hints.getSessionEventCount('tabSwitch', '*');
  const anyPinned = tabs.tabs.some((t) => t.pinned);
  const tabsPinHint = useFeatureHint(
    'tabs.pin',
    tabSwitchCount >= 3 && !anyPinned && tabs.activeId !== null,
  );

  // Tabs the previous session left behind, as main restored them at launch.
  const [restoredAtLaunch, setRestoredAtLaunch] = React.useState(false);
  const [launchCountKnown, setLaunchCountKnown] = React.useState(false);
  React.useEffect(() => {
    let cancelled = false;
    void readLaunchTabCount().then((n) => {
      if (cancelled) return;
      setLaunchCountKnown(true);
      if (n > 0 && !isLaunchRestoreConsumed()) setRestoredAtLaunch(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  // Agent Access (X30 §12, X06 §4): offered once a collection is open on a live
  // Connection, while Agent Access is off and nothing is shared yet, pointing at
  // the sidebar's Agents switch, so only while the sidebar is drawn.
  const { state: agentAccess, failed: agentAccessFailed, retry: retryAgentAccess } = useAgentAccessRead();
  // Home's per-Connection Agent activity, read once the Agents tab first opens
  // and kept for the run, so coming back to Home never re-reads the log.
  const [agentsSeen, setAgentsSeen] = React.useState(false);
  if (agentsTab.open && !agentsSeen) setAgentsSeen(true);
  const connectionIds = React.useMemo(() => connections.map((c) => c.id), [connections]);
  const { activity: connectionActivity, retry: retryConnectionActivity } = useConnectionActivity(connectionIds, agentsSeen);
  // The status bar's "reading": any call in the last few seconds, from the live push alone.
  const agentReading = useAgentReading();
  // X28: the open Proposals, read once here for every surface that shows one.
  useProposalSync();
  useNoteProposalSync();
  useUnreviewedNotesSync();
  const openProposals = useOpenProposals();
  const openNoteProposals = useOpenNoteProposals();
  const agentsShareHint = useFeatureHint(
    'agents.share',
    activeCollection !== null &&
      !agentsFocused &&
      !sidebarCollapsed &&
      focusedConnection?.status === 'connected' &&
      agentAccess !== null &&
      !agentAccess.enabled &&
      !connections.some((c) => c.shareWithAgents),
  );
  const startupRestoreHint = useFeatureHint(
    'startup.restore',
    restoredAtLaunch && tabs.tabs.length > 0,
  );
  const startupRestoreVisible = startupRestoreHint.visible;
  React.useEffect(() => {
    if (startupRestoreVisible) consumeLaunchRestore();
  }, [startupRestoreVisible]);
  // Tell launch-time layers (What's new) when the hint is out of the way: once
  // it has shown and closed, or once every input says it never will.
  const restoreHintWontShow =
    launchCountKnown &&
    hints.loaded &&
    (!restoredAtLaunch ||
      HINTS_SUPPRESSED ||
      hints.isDismissed('startup.restore') ||
      (!tabs.loading && tabs.tabs.length === 0));
  const restoreHintShown = React.useRef(false);
  React.useEffect(() => {
    if (startupRestoreVisible) restoreHintShown.current = true;
    else if (restoreHintShown.current || restoreHintWontShow) settleRestoreHint();
  }, [startupRestoreVisible, restoreHintWontShow]);

  const currentQueryKey = React.useMemo(() => {
    if (!activeCollection) return '';
    const compiled = compileFindOptions(activeCollection.state.builder);
    const filter = currentFilterJson(activeCollection.state) ?? '<invalid>';
    const { skip, limit } = effectivePageLimit(
      compiled.limit,
      activeCollection.state.page,
      activeCollection.state.pageSize,
      compiled.skip,
    );
    return queryRunKey({
      connectionId: activeCollection.connectionId,
      dbName: activeCollection.dbName,
      collection: activeCollection.collection,
      filter,
      sort: compiled.sort ?? '',
      projection: activeCollection.state.builder.projection,
      projectionRaw: activeCollection.state.builder.projectionRaw,
      limit,
      skip,
      // The same options `useQueryRunner` records its key with (W14 §9).
      collation: compiled.collation,
      hint: compiled.hint,
      maxTimeMS: compiled.maxTimeMS,
      readPreference: compiled.readPreference,
    });
  }, [activeCollection]);
  const savedCreateCount = hints.getSessionEventCount('queryRun', currentQueryKey);
  const savedCreateHint = useFeatureHint(
    'saved.create',
    savedCreateCount >= 3 && !!activeCollection,
  );

  const collectionSuggestionContext = React.useMemo<SuggestionContext | null>(() => {
    if (!activeCollection) return null;
    return {
      connectionId: activeCollection.connectionId,
      dbName: activeCollection.dbName,
      collection: activeCollection.collection,
      recentDocs: activeCollection.state.lastRun?.documents,
    };
  }, [activeCollection]);

  const queryRunner = useQueryRunner({
    active: activeCollection
      ? {
          id: activeCollection.id,
          connectionId: activeCollection.connectionId,
          dbName: activeCollection.dbName,
          collection: activeCollection.collection,
          state: activeCollection.state,
        }
      : null,
    patchCollectionState: tabs.patchCollectionState,
    recordSessionEvent: hints.recordSessionEvent,
  });
  const showLoading = queryRunner.isLoading;

  // The first hint a new user sees should be about Run, not a secondary
  // feature. Workspace's own auto-run effect means `lastRun` is set almost
  // as soon as a tab opens, so gating on "no lastRun" would essentially
  // never fire once the user starts editing. `savedCreateCount` is this same
  // query's exact run-key looked up in this session's run tally (recorded
  // by `useQueryRunner` on every completed run, further up in this file) —
  // zero means the query on screen right now has never actually been run,
  // whether because nothing has run yet or because it was edited since the
  // last one that did. Gated on the same two conditions the Run button
  // itself gates on (`QueryBar`'s `canRun`), or the hint would teach "Press
  // Run" while Run is disabled (an unparseable filter) or mid-flight
  // (Cancel has replaced Run).
  const runExecuteHint = useFeatureHint(
    'run.execute',
    activeView === 'documents' &&
      !!activeCollection &&
      !queryRunner.isLoading &&
      findProblem(activeCollection.state) === null &&
      savedCreateCount === 0,
    documentsOnScreen,
  );

  // Auto-runs the base query on a fresh/restored tab landing on Documents
  // with no prior run, only while the query is still at its default shape
  // (so a loaded saved query isn't clobbered), and never against a Dormant
  // Connection. Deps are deliberately just the landing triggers, not the
  // query sub-fields — depending on those would re-fire on every keystroke.
  // A saved query the palette is loading into a tab (X07 §13.5), or a query
  // it is starting there (§13.6). A tab just opened is not in the tab state
  // until the render after `openCollection` settles, so the load waits for it
  // there; until then the tab must not auto-run its default `{}` query.
  const pendingSavedRef = React.useRef<
    // `agentSeeded`: an Agent's query (X30 §5.2), marked on the tab so it never runs by itself.
    | { kind: 'saved'; tabId: string; payload: LegacySavedFindPayload; run: boolean; agentSeeded?: true }
    | { kind: 'filter'; tabId: string; request: FilterRequest }
    | { kind: 'rename'; tabId: string; savedId: string }
    // A tab a `latelier://` link opened (X32 §6): it shows and does not run, since a link carries no query.
    | { kind: 'hold'; tabId: string }
    // `before` is the tab list the open was asked against: the run waits for a newer one.
    | { kind: 'runPipeline'; tabId: string; savedId: string; before: WorkspaceTab[] }
    | null
  >(null);
  const [pendingSavedTick, setPendingSavedTick] = React.useState(0);
  // A tab the palette switched to Documents to start a query on: the switch
  // re-fires the auto-run below, once, after the pending load has cleared.
  const skipAutoRunRef = React.useRef<string | null>(null);
  // Bumped by each saved query the palette loads, added to PanelBody's own load counter.
  const [savedLoadGen, setSavedLoadGen] = React.useState(0);
  // W01 §14.10 — the tab in front when the launch restore lands runs once,
  // whatever its filter, and the focus then rests in its filter editor rather
  // than on <body>. `undefined` until the restore has landed, then that tab's
  // id until it has run; every other tab stays lazy.
  const restoredTabRef = React.useRef<string | null | undefined>(undefined);
  // The tab whose filter is still owed that focus.
  const focusFilterRef = React.useRef<string | null>(null);
  // Opens that must run nothing (a link, an Agent surface) still waiting for main. Leaving the Agents tab
  // puts the stored tab in front at once, before the open can mark it, so no tab runs by itself meanwhile.
  const unrunOpensRef = React.useRef(0);
  // Bumped when such an open fails, so the tab left in front gets the automatic run it was denied.
  const [unrunOpenFailures, setUnrunOpenFailures] = React.useState(0);
  React.useEffect(() => {
    if (tabs.loading) return;
    if (restoredTabRef.current === undefined) restoredTabRef.current = activeCollection?.id ?? null;
    if (unrunOpensRef.current > 0) return;
    if (!activeCollection) return;
    if (activeView !== 'documents') return;
    if (skipAutoRunRef.current === activeCollection.id) {
      skipAutoRunRef.current = null;
      return;
    }
    if (activeCollection.state.lastRun) return;
    // An Agent's query, or a tab opened without one (`heldUnrun`), waits for the user's Run, even in the
    // launch-restored tab, on a connect, after a relaunch.
    if (activeCollection.state.agentSeeded || activeCollection.state.heldUnrun) {
      if (restoredTabRef.current === activeCollection.id) restoredTabRef.current = null;
      return;
    }
    // With "Connect on launch" off, the run must not open the Connection by
    // itself: a read on one the list has not named yet would connect it.
    const held = restoredTabRef.current === activeCollection.id && (!prefsReady || !connectOnLaunch);
    if (held && focusedConnection?.status !== 'connected') return;
    // A restored query is the user's own, so it runs only against a
    // Connection known to be connected and only when it can run as written.
    const restored =
      restoredTabRef.current === activeCollection.id &&
      focusedConnection?.status === 'connected' &&
      findProblem(activeCollection.state) === null;
    if (!restored && !isDefaultQueryState(activeCollection.state)) return;
    if (pendingSavedRef.current?.tabId === activeCollection.id) return;
    if (isKnownNotConnected(focusedConnection)) return;
    if (restoredTabRef.current === activeCollection.id) {
      restoredTabRef.current = null;
      focusFilterRef.current = activeCollection.id;
    }
    void queryRunner.run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabs.loading, activeCollection?.id, activeView, queryRunner.run, focusedConnection, unrunOpenFailures, prefsReady, connectOnLaunch]);
  // After the run above, once the Filter Bar is on screen. Only from <body>:
  // a dialog or a field the user already reached keeps the focus. The run can
  // start before the Connections have loaded, and the Connection pane then
  // stands in for the Filter Bar until the connect lands, so the focus stays
  // owed until the filter is there (#1173), or the user has gone elsewhere.
  React.useEffect(() => {
    if (focusFilterRef.current === null || initialLoadPending) return;
    const stillThere = focusFilterRef.current === activeCollection?.id && activeView === 'documents';
    const filter = stillThere ? document.getElementById('query-bar-filter') : null;
    if (stillThere && !filter) return;
    focusFilterRef.current = null;
    if (document.activeElement === document.body) filter?.focus();
  }, [initialLoadPending, tabs.loading, activeCollection?.id, activeView, focusedConnection]);

  // Refs let palette-command perform() closures see fresh values without
  // re-registering on every state tick.
  const activeRef = useLatest(active);
  const activeCollectionRef = useLatest(activeCollection);
  const tabsRef = useLatest(tabs);
  const focusedConnectionRef = useLatest(focusedConnection);
  // W01 §14.8: reopens the newest closed tab whose Connection still exists.
  const knownConnectionsRef = useLatest(connections);
  const connectionsLoadingRef = useLatest(connectionsLoading);
  const reopenClosed = React.useCallback(
    () => reopenClosedTab(tabsRef.current, knownConnectionsRef.current, connectionsLoadingRef.current),
    [tabsRef, knownConnectionsRef, connectionsLoadingRef],
  );

  // Agents mode (X30 §2): switching to Agents brings the Agents tab forward on
  // the page it last showed; switching to Databases brings back the stored tab
  // that was in front. Choosing a tab in the strip never changes the mode.
  const agentsTabRef = useLatest(agentsTab);
  const sidebarModeRef = useLatest(sidebarMode);
  const pendingSidebarFocus = React.useRef(false);
  const changeSidebarMode = React.useCallback(
    (mode: SidebarMode, opts: { focusSidebar?: boolean; page?: AgentsPage } = {}) => {
      setSidebarMode(mode);
      if (mode === 'agents') agentsTabRef.current.show(opts.page);
      else agentsTabRef.current.unfocus();
      if (opts.focusSidebar) {
        pendingSidebarFocus.current = true;
        if (panelPrefsRef.current.sidebarCollapsed) panelPrefsRef.current.toggleSidebar();
      }
    },
    [setSidebarMode, agentsTabRef, panelPrefsRef],
  );
  // Focus lands once the sidebar is drawn: a collapsed one opens first.
  React.useEffect(() => {
    if (!pendingSidebarFocus.current) return;
    const target = document.querySelector<HTMLElement>('[aria-label="Sidebar mode"] [role="tab"][aria-selected="true"]');
    if (!target) return;
    pendingSidebarFocus.current = false;
    target.focus();
  });
  /** Shows an Agents page in the Agents tab, in Agents mode (the palette, Home's links, Settings). */
  const showAgentsPage = React.useCallback(
    (page: AgentsPage) => changeSidebarMode('agents', { page }),
    [changeSidebarMode],
  );
  // X30 §12: the Agents pages and the mode, from the palette.
  useRegisterCommands(
    [
      { id: 'agents.home', title: 'Agents: Home', group: 'navigation', keywords: ['agent', 'mcp', 'needs you'], perform: () => showAgentsPage(HOME_PAGE) },
      {
        id: 'agents.connect',
        title: 'Agents: Connect an Agent',
        group: 'navigation',
        keywords: ['agent', 'mcp', 'token', 'setup', 'claude', 'cursor'],
        perform: () => showAgentsPage({ kind: 'connect' }),
      },
      { id: 'agents.activity', title: 'Agents: All activity', group: 'navigation', keywords: ['agent', 'log', 'calls'], perform: () => showAgentsPage({ kind: 'activity' }) },
      {
        id: 'agents.setup',
        title: 'Agents: Setup & capabilities',
        group: 'navigation',
        keywords: ['agent', 'access', 'bridge', 'tools', 'settings'],
        perform: () => showAgentsPage({ kind: 'setup' }),
      },
      {
        id: 'view.agents.toggle',
        title: 'Toggle Agents sidebar',
        group: 'view',
        shortcut: '⌘⇧A',
        keywords: ['agents', 'databases', 'sidebar', 'mode'],
        toggle: { checked: sidebarMode === 'agents' },
        perform: () => changeSidebarMode(sidebarModeRef.current === 'agents' ? 'databases' : 'agents'),
      },
    ],
    [showAgentsPage, changeSidebarMode, sidebarMode, sidebarModeRef],
  );
  // Settings → Agent Access → Open Agents, which cannot reach this state directly.
  React.useEffect(() => {
    const take = () => {
      const page = takeAgentsPageRequest();
      if (page) showAgentsPage(page);
    };
    take();
    return onAgentsPageRequest(take);
  }, [showAgentsPage]);

  // "Go to Indexes" / "Go to Schema" from the palette: the Structure view may
  // not be mounted yet when the command runs, so the scroll waits for the
  // render that shows it. The nonce re-runs it when Structure is already
  // active. Both sections share one scroller, so selecting the view alone can
  // leave the schema below a long index list.
  const structureScrollRef = React.useRef<'Indexes' | 'Schema' | null>(null);
  const [structureScrollNonce, setStructureScrollNonce] = React.useState(0);
  // A tab the palette has just opened is not in the tab state until the next
  // render, and a view switch on an unknown tab is dropped: it waits for it.
  const pendingStructureRef = React.useRef<{ tabId: string; section: 'Indexes' | 'Schema' } | null>(null);
  const showStructure = React.useCallback(
    (tabId: string, section: 'Indexes' | 'Schema') => {
      if (!tabsRef.current.tabs.some((t) => t.id === tabId)) {
        pendingStructureRef.current = { tabId, section };
        return;
      }
      pendingStructureRef.current = null;
      structureScrollRef.current = section;
      setStructureScrollNonce((n) => n + 1);
      tabsRef.current.setActiveView(tabId, 'structure');
    },
    [tabsRef],
  );
  React.useEffect(() => {
    const pending = pendingStructureRef.current;
    if (pending && tabs.tabs.some((t) => t.id === pending.tabId)) showStructure(pending.tabId, pending.section);
  }, [tabs.tabs, showStructure]);
  React.useEffect(() => {
    const target = structureScrollRef.current;
    if (!target || activeView !== 'structure') return;
    structureScrollRef.current = null;
    const find = () =>
      document.querySelector<HTMLElement>(`[data-structure-section="${target}"]`);
    // jsdom has no scrollIntoView.
    const scroll = (el: HTMLElement) => el.scrollIntoView?.({ block: 'start' });
    const now = find();
    if (now) {
      scroll(now);
      return;
    }
    // Structure holds its sections back until the collection details settle,
    // so the region may mount after this effect; wait for it, but not forever.
    const observer = new MutationObserver(() => {
      const el = find();
      if (!el) return;
      observer.disconnect();
      scroll(el);
    });
    observer.observe(document.body, { childList: true, subtree: true });
    const timer = window.setTimeout(() => observer.disconnect(), 5000);
    return () => {
      observer.disconnect();
      window.clearTimeout(timer);
    };
  }, [structureScrollNonce, activeView]);

  // Stable callbacks for the major panels, reading state via the `*Ref` bag
  // so an unrelated re-render doesn't cascade through every child.
  // `useQueryRunner` returns a fresh object each render; depend on `run` alone.
  const { run, cancel: cancelRun, isRunning } = queryRunner;
  const onUserRun = React.useCallback(() => completeFirstStep('run-query'), [completeFirstStep]);
  const collectionTabActions = useCollectionTabActions({
    activeCollectionRef,
    tabs,
    run,
    cancel: cancelRun,
    onUserRun,
  });
  const {
    patchActiveCollection,
    patchActiveCollectionWith,
    runActiveCollection,
    cancelActiveCollection,
    selectActiveView,
  } = collectionTabActions;

  // W16 Tier 4 — ExplainDrawer's "Create an index for this query". Kept as
  // plain tab-scoped state (not tab persisted state) because it's a one-shot
  // UI trigger, not data: `openCreateIndex` sets it and switches to
  // Structure; `IndexesTab` (via `PanelBody`/`StructureView`) opens the
  // drawer from it and immediately calls `onCreateIndexConsumed` — see that
  // callback's own comment for why a stale request can't be left set past
  // its one use.
  const [createIndexRequest, setCreateIndexRequest] = React.useState<
    (IndexCreateRequest & { tabId: string }) | null
  >(null);
  const openCreateIndex = React.useCallback(
    (suggestion: IndexCreateRequest['suggestion']) => {
      const a = activeCollectionRef.current;
      if (!a) return;
      setCreateIndexRequest({ tabId: a.id, requestId: crypto.randomUUID(), suggestion });
      selectActiveView('structure');
    },
    [activeCollectionRef, selectActiveView],
  );
  const openDocuments = React.useCallback(() => selectActiveView('documents'), [selectActiveView]);
  const onCreateIndexConsumed = React.useCallback(() => setCreateIndexRequest(null), []);
  // The post-write refresh target, resolved fresh from `tabsRef` at
  // completion time rather than snapshotted, since a drawer pinned to tab A
  // must refresh A even after the user switches to tab B.
  const resolveRunnerTarget = React.useCallback(
    (tabId: string): RunnerTarget | null => {
      const t = tabsRef.current.tabs.find((x) => x.id === tabId);
      if (t?.kind !== 'collection') return null;
      return {
        id: t.id,
        connectionId: t.connectionId,
        dbName: t.dbName,
        collection: t.collection,
        state: t.state,
      };
    },
    [tabsRef],
  );
  // The tabs a write elsewhere refreshes (an Undo, an Import). One still waiting for the user's first Run
  // shows no result to refresh, and a refresh would run it for them.
  const resolveNamespaceTargets = React.useCallback(
    (ns: UndoTarget): RunnerTarget[] =>
      tabsRef.current.tabs.flatMap((t) =>
        t.kind === 'collection' &&
        t.connectionId === ns.connectionId &&
        t.dbName === ns.dbName &&
        t.collection === ns.collection &&
        !t.state.agentSeeded &&
        !t.state.heldUnrun
          ? (resolveRunnerTarget(t.id) ?? [])
          : [],
      ),
    [resolveRunnerTarget, tabsRef],
  );
  React.useEffect(
    () =>
      registerCollectionRerun((ns) => {
        for (const t of resolveNamespaceTargets(ns)) void run(undefined, t);
      }),
    [resolveNamespaceTargets, run],
  );
  React.useEffect(
    () =>
      registerTabRetarget(async (from, newCollection) => {
        // Read before the move: `tabsRef` follows it only after a render.
        const moved = resolveNamespaceTargets(from);
        // A tab that did not move must not be filled with the other name's rows.
        if (!(await tabsRef.current.retargetCollection({ ...from, newCollection }))) return;
        for (const t of moved) void run(undefined, { ...t, collection: newCollection });
      }),
    [resolveNamespaceTargets, run, tabsRef],
  );
  const activeIsView =
    activeCollection !== null &&
    isViewCollection(
      navigatorData.tree,
      activeCollection.connectionId,
      activeCollection.dbName,
      activeCollection.collection,
    );
  // The target comes from the dialog that was opened, not from the focused tab:
  // the focus can move while a dialog is open.
  const openCollectionTab = React.useCallback(
    (target: { connectionId: string; dbName: string; collection: string }) => {
      void tabsRef.current.openCollection({ ...target, reuseExisting: true });
    },
    [tabsRef],
  );
  const documentDialogs = useDocumentDialogs({
    activeCollectionRef,
    queryRunner,
    activeTabId: tabs.activeId,
    resolveRunnerTarget,
    resolveNamespaceTargets,
    readOnly: focusedConnection?.readOnly ?? false,
    isView: activeIsView,
  });
  const {
    openEdit,
    setDeleteDoc,
    openInsertModal,
    openDeleteAllModal,
    openUpdateAllModal,
    openDuplicate,
  } = documentDialogs;
  const openSaveModal = React.useCallback(
    () => setQueryBarSaveOpen(true),
    [],
  );
  // Table view's inline single-field edit (W18 §8, Quick Edit): the same
  // one-path guarded save the Document Editor uses (`documentDiff.ts`'s
  // `buildUpdateRequest`), so a concurrent change to the loaded value is
  // caught instead of silently overwritten, and `newValue`'s own type
  // (string, boolean, or a revived BSON numeric instance) is what gets
  // written — never a re-typed string coerced into another field's type. No
  // drawer to show an inline error, so this uses `notify` instead.
  // Returns the write's settlement, not just fires it: the boolean Quick
  // Edit toggle (`TableCell`, W18 §8) is a controlled checkbox with no
  // separate "editing" draft, so it needs to know when an in-flight write
  // has landed to disable itself and stop a second click mid-flight from
  // firing a guard built on the value the first click is still saving.
  const updateField = React.useCallback(
    (doc: unknown, fieldPath: string, newValue: unknown): Promise<UpdateFieldOutcome> => {
      const a = activeCollectionRef.current;
      if (!a) return Promise.resolve({ ok: false, message: 'No collection is open to save to' });
      const revived = ejsonParse<unknown>(JSON.stringify(doc));
      if (!isPlainDocument(revived)) {
        const message = 'Cannot edit a document without an _id';
        notify.error(message);
        return Promise.resolve({ ok: false, message });
      }
      const original = revived as Record<string, unknown>;
      const draft = setAtSegments(original, [fieldPath], newValue);
      let request;
      try {
        request = buildUpdateRequest(original, draft);
      } catch (e) {
        const message = getErrorMessage(e, 'Cannot save this value');
        notify.error(message);
        return Promise.resolve({ ok: false, message });
      }
      if (request === null) return Promise.resolve(OK); // unchanged — same field, same value
      // Re-runs the tab edited, not whichever has focus when the write
      // lands: a bare `run()` would refresh the wrong tab if focus moved
      // while the request was in flight. Resolved live, so a tab closed
      // meanwhile resolves without running anything else.
      const rerunEdited = (): Promise<void> => {
        const target = resolveRunnerTarget(a.id);
        return target ? run(undefined, target) : Promise.resolve();
      };
      return api.doc
        .updateOne({
          connectionId: a.connectionId,
          dbName: a.dbName,
          collection: a.collection,
          filterJson: request.filterJson,
          updateJson: request.updateJson,
        })
        .then(({ matchedCount, auditId }): Promise<UpdateFieldOutcome> | UpdateFieldOutcome => {
          // Guarded: nothing matching means the field (or the document)
          // changed since it was loaded, not that the write landed unseen.
          if (matchedCount === 0) {
            const message = 'This document changed since it was loaded; the edit was not saved.';
            notify.error(message, { title: 'Update failed' });
            return { ok: false, message };
          }
          // Quick Edit can change a field's type, and never passes through
          // `useDocumentDialogs`, so it drops the field-suggestion sample itself.
          invalidateSampleSchemaCache(a.connectionId, a.dbName, a.collection);
          // Returned (not fired-and-forgotten): the boolean Quick Edit
          // toggle stays disabled off this same promise (`TableCell`'s
          // `pendingBoolean`) until the row it reads its checked state from
          // actually reflects the write — resolving before the re-run lands
          // would re-enable it against the stale value, and a second click
          // there would guard its compare-and-set on that stale value too.
          const refreshed = rerunEdited();
          // The undo is the collection's, and ⌘Z runs it from any tab on it:
          // all of them re-run, whether or not the edited tab is still open.
          offerUndo(
            'Field updated',
            auditId,
            () => {
              invalidateSampleSchemaCache(a.connectionId, a.dbName, a.collection);
              for (const t of resolveNamespaceTargets(a)) void run(undefined, t);
            },
            a,
          );
          return refreshed.then(() => OK);
        })
        .catch((e: unknown): Promise<UpdateFieldOutcome> | UpdateFieldOutcome => {
          const message = getErrorMessage(e, 'Update failed');
          notify.error(message, { title: 'Update failed' });
          const failed: UpdateFieldOutcome = { ok: false, message };
          if (!mayHaveWritten(e)) return failed;
          // The edit may have landed: show what the server holds now, and
          // stop offering an undo of the change before it. Returned after the
          // re-run for the same reason as a write that landed.
          invalidateSampleSchemaCache(a.connectionId, a.dbName, a.collection);
          forgetUndo(a);
          return rerunEdited().then(() => failed);
        });
    },
    [activeCollectionRef, resolveNamespaceTargets, resolveRunnerTarget, run],
  );
  const workspaceActions = React.useMemo<CollectionWorkspaceActions>(
    () => ({
      patch: patchActiveCollection,
      patchWith: patchActiveCollectionWith,
      run: runActiveCollection,
      cancel: cancelActiveCollection,
      openEdit,
      openDelete: setDeleteDoc,
      openDeleteAll: openDeleteAllModal,
      openUpdateAll: openUpdateAllModal,
      openInsert: openInsertModal,
      openSave: openSaveModal,
      expandBuilder,
      updateField,
      openDuplicate,
      openCreateIndex,
      openDocuments,
    }),
    [
      patchActiveCollection,
      patchActiveCollectionWith,
      runActiveCollection,
      cancelActiveCollection,
      openEdit,
      setDeleteDoc,
      openDeleteAllModal,
      openUpdateAllModal,
      openInsertModal,
      openSaveModal,
      expandBuilder,
      updateField,
      openDuplicate,
      openCreateIndex,
      openDocuments,
    ],
  );
  const metaTabId = activeCollection?.id;
  const metaConnectionId = activeCollection?.connectionId;
  const metaDbName = activeCollection?.dbName;
  const metaCollection = activeCollection?.collection;
  // Keyed on the identity's own fields: the tab is a new object on every
  // keystroke, and every result row reads this (#310).
  const workspaceMeta = React.useMemo<CollectionWorkspaceMeta | null>(
    () =>
      metaTabId !== undefined && metaConnectionId !== undefined && metaDbName !== undefined && metaCollection !== undefined
        ? {
            connectionId: metaConnectionId,
            dbName: metaDbName,
            collection: metaCollection,
            tabId: metaTabId,
            isLoading: showLoading,
            isView: activeIsView,
          }
        : null,
    [metaTabId, metaConnectionId, metaDbName, metaCollection, showLoading, activeIsView],
  );
  // `actions` is the `workspaceActions` reference itself, not a rewrap, so
  // its identity only changes when that memo's own deps do.
  const panelBodyCollection = React.useMemo<PanelBodyCollectionProps | null>(
    () =>
      activeCollection && workspaceMeta
        ? {
            tab: activeCollection,
            meta: workspaceMeta,
            actions: workspaceActions,
            view: activeView,
            aggregationState,
            schemaState,
            suggestionContext: collectionSuggestionContext,
            savedRefreshKey,
          }
        : null,
    [
      activeCollection,
      workspaceMeta,
      workspaceActions,
      activeView,
      aggregationState,
      schemaState,
      collectionSuggestionContext,
      savedRefreshKey,
    ],
  );
  useRegisterCommands(
    [
      {
        id: 'tab.new',
        title: 'New tab…',
        group: 'workspace',
        shortcut: '⌘T',
        keywords: ['open', 'collection'],
        when: (ctx) => ctx.pathname === '/workspace',
        perform: () => setNewTabOpen(true),
      },
      {
        id: 'tab.new.aggregation',
        title: 'New aggregation tab on this collection',
        group: 'workspace',
        keywords: ['pipeline', 'aggregate'],
        when: () => activeCollectionRef.current !== null,
        perform: () => {
          const a = activeCollectionRef.current;
          if (!a) return;
          void tabsRef.current.openAggregation({
            connectionId: a.connectionId,
            dbName: a.dbName,
            collection: a.collection,
          });
        },
      },
      {
        id: 'tab.close',
        title: 'Close current tab',
        group: 'workspace',
        shortcut: '⌘W',
        when: () => activeRef.current !== null,
        perform: () => {
          const a = activeRef.current;
          if (a) void closeTabGuarded(tabsRef.current, a.id);
        },
      },
      {
        id: 'tab.reopen',
        title: 'Reopen closed tab',
        group: 'workspace',
        shortcut: '⌘⇧T',
        keywords: ['undo', 'closed', 'restore'],
        when: () => tabsRef.current.closedCount > 0,
        perform: () => void reopenClosed(),
      },
      {
        id: 'tab.pin.toggle',
        title: 'Pin tab',
        group: 'workspace',
        keywords: ['pinned', 'sticky', 'unpin', 'current', 'toggle'],
        // Reads `active` directly, not via the ref — useLatest lags by one render.
        toggle: { checked: !!active?.pinned },
        when: () => activeRef.current !== null,
        perform: () => {
          const a = activeRef.current;
          if (a) void tabsRef.current.setPinned(a.id, !a.pinned);
        },
      },
      {
        id: 'shell.toggle',
        title: 'Console',
        group: 'workspace',
        shortcut: '⌃`',
        keywords: ['mongosh', 'repl', 'terminal', 'shell', 'open', 'close', 'toggle'],
        toggle: { checked: shellOpen },
        when: () => focusedConnectionRef.current !== null,
        perform: () => setShellOpen((v) => !v),
      },
      {
        id: 'view.structure.schema',
        title: 'Go to schema',
        group: 'view',
        keywords: ['structure', 'fields', 'types', 'sample'],
        when: () => activeCollectionRef.current !== null,
        perform: () => {
          const a = activeCollectionRef.current;
          if (a) showStructure(a.id, 'Schema');
        },
      },
      {
        id: 'view.structure.indexes',
        title: 'Go to indexes',
        group: 'view',
        keywords: ['structure', 'index'],
        when: () => activeCollectionRef.current !== null,
        perform: () => {
          const a = activeCollectionRef.current;
          if (a) showStructure(a.id, 'Indexes');
        },
      },
      {
        id: 'query.drawer.toggle',
        title: 'Query builder',
        group: 'query',
        shortcut: '⌘⇧B',
        keywords: ['builder', 'filter', 'panel', 'inspector', 'drawer', 'expand', 'collapse', 'toggle'],
        toggle: { checked: !builderCollapsed },
        // Builder is shut and hidden outside documents view and absent for script tabs.
        when: () =>
          activeCollectionRef.current !== null &&
          (activeCollectionRef.current.state.activeView ?? 'documents') === 'documents',
        // The palette stays open on a toggle, so focus stays in it: ⌘⇧B moves
        // focus with the Inspector, this does not.
        perform: toggleBuilder,
      },
      {
        id: 'view.sidebar.toggle',
        title: 'Toggle sidebar',
        group: 'view',
        shortcut: '⌘B',
        keywords: ['navigator', 'collections', 'panel', 'expand', 'collapse'],
        toggle: { checked: !sidebarCollapsed },
        perform: () => panelPrefsRef.current.toggleSidebar(),
      },
      {
        id: 'query.focus',
        title: 'Focus filter',
        group: 'query',
        shortcut: '⌘L',
        keywords: ['query', 'search', 'input'],
        when: () =>
          activeCollectionRef.current !== null &&
          (activeCollectionRef.current.state.activeView ?? 'documents') === 'documents',
        perform: () => document.getElementById('query-bar-filter')?.focus(),
      },
      ...(
        [
          ['documents', 'Go to documents', '⌥1'],
          ['aggregation', 'Go to aggregation', '⌥2'],
          ['structure', 'Go to schema & indexes', '⌥3'],
          ['live', 'Go to live changes', '⌥4'],
        ] as const
      ).map(([view, title, shortcut]) => ({
        id: `view.${view}`,
        title,
        group: 'view' as const,
        shortcut,
        keywords:
          view === 'structure' ? ['structure', 'fields', 'index'] : view === 'live' ? ['live', 'tail', 'watch', 'change stream'] : [view],
        // eslint-disable-next-line react-hooks/refs
        when: () => activeCollectionRef.current !== null,
        perform: () => {
          const a = activeCollectionRef.current;
          // eslint-disable-next-line react-hooks/refs
          if (a) tabsRef.current.setActiveView(a.id, view);
        },
      })),
      {
        id: 'query.run',
        title: 'Run query',
        group: 'query',
        shortcut: '⌘↵',
        keywords: ['execute', 'find'],
        when: () => activeCollectionRef.current !== null,
        perform: () => { void queryRunner.run(undefined, undefined, onUserRun); },
      },
      {
        // Registered here, not in BuilderPane, which is unmounted while collapsed.
        id: 'query.save',
        title: 'Save query',
        group: 'query',
        keywords: ['bookmark', 'persist'],
        when: () => activeCollectionRef.current !== null,
        perform: () => setQueryBarSaveOpen(true),
      },
      {
        id: 'query.copy',
        title: 'Copy MQL to clipboard',
        group: 'query',
        keywords: ['copy', 'filter'],
        when: () => activeCollectionRef.current !== null,
        // An empty filter is `{}` once the builder has written one, as the live count reads it.
        disabledReason: () => {
          const raw = (activeCollectionRef.current?.state.queryRaw ?? '').trim();
          return raw === '' || raw === '{}' ? 'Type a filter first' : null;
        },
        perform: () => {
          const raw = activeCollectionRef.current?.state.queryRaw ?? '';
          if (raw) void copyToClipboard(raw, 'Query copied to the clipboard.');
        },
      },
      // The Run menu's Copy query as…, one command per target (W05 §9.5).
      ...CODE_LANGS.map(({ lang, label }) => ({
        id: `query.copy-as.${lang}`,
        title: `Copy query as ${label}`,
        group: 'query' as const,
        keywords: ['copy', 'code', 'snippet', 'driver', 'find'],
        when: () =>
          activeCollectionRef.current !== null &&
          (activeCollectionRef.current.state.activeView ?? 'documents') === 'documents',
        perform: () => {
          const a = activeCollectionRef.current;
          if (a) copyQueryAsCode(lang, a.state, a.collection);
        },
      })),
      {
        id: 'doc.insert',
        title: 'Insert document…',
        group: 'workspace',
        keywords: ['insert', 'add', 'new', 'document', 'create'],
        when: () =>
          activeCollectionRef.current !== null &&
          activeCollectionRef.current.state.activeView === 'documents',
        // Worded like the view document dialog's note.
        disabledReason: () => (activeIsView ? "This is a view, so documents can't be inserted here" : null),
        perform: () => openInsertModal(),
      },
      {
        id: 'references.configure',
        title: 'Configure references',
        group: 'references',
        keywords: ['link', 'foreign', 'lookup'],
        when: () => activeCollectionRef.current !== null,
        perform: () => setRefEditorOpen(true),
      },
      ...(['Tree', 'JSON', 'Table'] as const).map((mode) => ({
        id: `view.mode.${mode.toLowerCase()}`,
        title: `Show results as ${mode}`,
        group: 'view' as const,
        keywords: ['view'],
        when: () =>
          // eslint-disable-next-line react-hooks/refs
          !!activeCollectionRef.current && activeCollectionRef.current.state.view !== mode,
        perform: () => {
          const a = activeCollectionRef.current;
          // eslint-disable-next-line react-hooks/refs
          if (a) tabsRef.current.patchCollectionState(a.id, { view: mode });
        },
      })),
    ],
    [active?.pinned, builderCollapsed, sidebarCollapsed, shellOpen, toggleBuilder, activeIsView, showStructure],
  );

  // `⌘K → orders`-style commands for every collection of the focused
  // Connection. The sweep fills the navigator's own cache, so the navigator
  // never fetches what the palette already has, and the reverse.
  const { tree: navigatorTree, loadDbs, loadColls } = navigatorData;
  // The Focused Tab's Connection, or with no tab the most recently connected
  // Open Connection, so a palette connect lists its collections at once.
  const sweepId = sweepConnectionId(focusedConnectionId, connections);
  const sweepCache = sweepId ? ownGet(navigatorTree.caches, sweepId) : undefined;
  const sweepIsConnected = connections.find((c) => c.id === sweepId)?.status === 'connected';
  const sweepPending = sweepIsConnected && isSweepPending(sweepCache);
  React.useEffect(() => {
    publishPaletteCollections({ connectionId: sweepIsConnected ? sweepId : null, pending: sweepPending });
  }, [sweepId, sweepIsConnected, sweepPending]);
  React.useEffect(() => () => publishPaletteCollections({ connectionId: null, pending: false }), []);
  // One attempt per database per database list: a database whose listing
  // failed is not retried on every render, and a refreshed list sweeps again.
  const sweptRef = React.useRef<{ dbs: DbInfo[] | null; done: Set<string> }>({
    dbs: null,
    done: new Set(),
  });
  // Databases a reconnect left with a stale listing: swept again although cached.
  const relistRef = React.useRef<{ id: string | null; names: Set<string> }>({ id: null, names: new Set() });
  const [relists, setRelists] = React.useState(0);
  React.useEffect(() => {
    if (!sweepId || !sweepIsConnected) return;
    if (reconnectedRef.current.delete(sweepId)) {
      // The expanded databases were already re-listed by the status sync.
      const id = sweepId;
      const expanded = ownGet(navigatorTree.expanded, id) ?? {};
      void loadDbs(id, { force: true }).then((dbs) => {
        const names = (dbs ?? []).filter((d) => !ownGet(expanded, d.name)).map((d) => d.name);
        relistRef.current = { id, names: new Set(names) };
        sweptRef.current = { dbs: null, done: new Set() };
        setRelists((n) => n + 1);
      });
      return;
    }
    const c = sweepCache;
    if (!c?.dbs) {
      if (!c?.dbsLoading && !c?.err) void loadDbs(sweepId);
      return;
    }
    if (sweptRef.current.dbs !== c.dbs) sweptRef.current = { dbs: c.dbs, done: new Set() };
    const { done } = sweptRef.current;
    const relist = relistRef.current.id === sweepId ? relistRef.current.names : null;
    // A few listings at a time, the navigator's own included, so a server with
    // hundreds of databases is not asked for all of them at once. Each one that
    // settles changes the cache and so runs this again for the next.
    let inFlight = c.dbs.filter((d) => ownGet(c.collsLoading, d.name)).length;
    for (const d of c.dbs) {
      if (inFlight >= SWEEP_CONCURRENCY) break;
      if (done.has(d.name) || ownGet(c.collsLoading, d.name)) continue;
      if (ownGet(c.colls, d.name) && !relist?.has(d.name)) continue;
      done.add(d.name);
      relist?.delete(d.name);
      inFlight++;
      // Names only: the sweep completes the palette, it does not need counts.
      void loadColls(sweepId, d.name, { stats: false });
    }
  }, [
    sweepId,
    sweepIsConnected,
    sweepCache,
    loadDbs,
    loadColls,
    reconnects,
    relists,
    navigatorTree.expanded,
  ]);
  // A collection dialog the navigator owns (Rename, Import, Drop), opened from
  // the palette. The navigator is unmounted while the sidebar is collapsed, so
  // the sidebar opens first: the dialog is the navigator's own.
  const [navigatorDialogRequest, setNavigatorDialogRequest] = React.useState<NavigatorDialogRequest | null>(null);
  const clearNavigatorDialog = React.useCallback(() => setNavigatorDialogRequest(null), []);
  const requestNavigatorDialog = React.useCallback(
    (request: NavigatorDialogRequest) => {
      if (panelPrefsRef.current.sidebarCollapsed) panelPrefsRef.current.toggleSidebar();
      setNavigatorDialogRequest(request);
    },
    [panelPrefsRef],
  );
  // The navigator's Reveal: a tab's "Reveal in sidebar" asks for a collection,
  // the palette's Reveal in navigator for a database on its own.
  const [navigatorRevealRequest, setNavigatorRevealRequest] = React.useState<NavigatorRevealInput | null>(null);
  const { dispatch: navigatorDispatch } = navigatorData;
  const revealDatabase = React.useCallback(
    (connectionId: string, dbName: string) => {
      if (panelPrefsRef.current.sidebarCollapsed) panelPrefsRef.current.toggleSidebar();
      navigatorDispatch({ type: 'expandedConnSet', id: connectionId });
      navigatorDispatch({ type: 'dbExpandedSet', connectionId, dbName, value: true });
      setNavigatorRevealRequest({ connectionId, dbName });
    },
    [panelPrefsRef, navigatorDispatch, setNavigatorRevealRequest],
  );

  // A palette connect lands on the Connection's root in the navigator, so the
  // next keys move through its databases instead of into the void.
  const revealConnectionRoot = React.useCallback(
    (connectionId: string) => {
      if (panelPrefsRef.current.sidebarCollapsed) panelPrefsRef.current.toggleSidebar();
      navigatorDispatch({ type: 'expandedConnSet', id: connectionId });
      setNavigatorRevealRequest({ connectionId });
    },
    [panelPrefsRef, navigatorDispatch, setNavigatorRevealRequest],
  );

  // A database this page just created or filled: list it, and open its branch.
  const showDatabase = React.useCallback(
    async (connectionId: string, dbName: string) => {
      await loadDbs(connectionId, { force: true });
      navigatorDispatch({ type: 'expandedConnSet', id: connectionId });
      navigatorDispatch({ type: 'dbExpandedSet', connectionId, dbName, value: true });
      await loadColls(connectionId, dbName, { force: true });
    },
    [loadDbs, loadColls, navigatorDispatch],
  );

  // Sample data (W01 §14.7.1), for the Connection in front: the Focused Tab's,
  // or with no tab the one the canvas names.
  const [sampleDataFor, setSampleDataFor] = React.useState<string | null>(null);
  const sampleDataConnection = connections.find((c) => c.id === sampleDataFor);
  const onSampleDataWritten = React.useCallback(
    (connectionId: string, collections: string[]) => {
      for (const collection of collections) {
        // A dropped sample database leaves these behind for the same names.
        forgetUndo({ connectionId, dbName: SAMPLE_DB, collection });
        invalidateSampleSchemaCache(connectionId, SAMPLE_DB, collection);
        // A tab kept open from before the database was dropped shows what it holds now.
        notifyCollectionChanged({ connectionId, dbName: SAMPLE_DB, collection });
        rerunCollection({ connectionId, dbName: SAMPLE_DB, collection });
      }
      void showDatabase(connectionId, SAMPLE_DB);
    },
    [showDatabase],
  );
  const inFront = active ? focusedConnection : mostRecentlyConnected(connections);
  const inFrontCache = inFront ? ownGet(navigatorTree.caches, inFront.id) : undefined;
  const sampleDataOffer =
    inFront?.status === 'connected' && !inFront.readOnly && inFrontCache?.dbs && !inFrontCache.err
      ? { id: inFront.id, exists: inFrontCache.dbs.some((d) => d.name === SAMPLE_DB) }
      : null;
  const sampleDataOfferId = sampleDataOffer?.id ?? null;
  const sampleDataExists = sampleDataOffer?.exists ?? false;
  useRegisterCommands(
    [
      {
        id: 'connection.add-sample-data',
        title: 'Add sample data…',
        group: 'connection',
        keywords: ['example', 'demo', 'try'],
        when: (ctx) => ctx.pathname === '/workspace' && sampleDataOfferId !== null,
        disabledReason: () => (sampleDataExists ? `${SAMPLE_DB} already exists on this server` : null),
        perform: () => setSampleDataFor(sampleDataOfferId),
      },
    ],
    [sampleDataOfferId, sampleDataExists],
  );

  // One Collection object per collection, and one Database object per
  // database, of every connected Connection (X07 §13.5), from what the
  // navigator has already listed: the sweep above lists the focused one, and
  // the palette asks nothing for the others. A Connection that is not
  // connected contributes nothing; its cache is a snapshot that can't be
  // opened from. Each action calls what the navigator's menu or the tab calls.
  const connectionsRef = useLatest(connections);
  // Query… and Filter by field…: the tab's drawer takes the request once the tab is in the state.
  const startQuery = React.useCallback((tabId: string, request: FilterRequest) => {
    pendingSavedRef.current = { kind: 'filter', tabId, request };
    setPendingSavedTick((n) => n + 1);
  }, [setPendingSavedTick]);
  const namespaceObjects = React.useMemo((): PaletteObject[] => {
    // Read when an action runs, never during render.
    const tabs = () => tabsRef.current;
    const objects: PaletteObject[] = [];
    for (const conn of openConnections) {
      const cache = ownGet(navigatorTree.caches, conn.id);
      if (!cache?.dbs) continue;
      const connectionId = conn.id;
      for (const d of cache.dbs) {
        objects.push(
          // eslint-disable-next-line react-hooks/refs
          databaseObject({
            connectionId,
            db: d.name,
            connectionName: conn.name,
            requestDialog: requestNavigatorDialog,
            reveal: revealDatabase,
          }),
        );
        for (const x of ownGet(cache.colls, d.name) ?? []) {
          objects.push(
            // eslint-disable-next-line react-hooks/refs
            collectionObject({
              connectionId,
              db: d.name,
              coll: x.name,
              isView: x.type === 'view',
              connectionName: conn.name,
              tabs,
              showStructure,
              requestDialog: requestNavigatorDialog,
              // This Connection, not the focused one: read when an action runs.
              dormant: () => isKnownNotConnected(connectionsRef.current.find((c) => c.id === connectionId)),
              running: queryRunner.isRunning,
              sampleSchema: () => getStructureEntries(connectionId, d.name, x.name),
              startQuery,
            }),
          );
        }
      }
    }
    return objects;
    // `openConnections` is a fresh array each render: key on what it says.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openConnectionsKey, navigatorTree.caches, tabsRef, showStructure, requestNavigatorDialog, revealDatabase, connectionsRef, queryRunner.isRunning, startQuery]);
  useRegisterObjects(namespaceObjects, [namespaceObjects]);

  // Commands mirroring a control that had none (X07 §13.5), each gated as
  // that control is shown or disabled and calling that control's handler.
  const scratchConnectionIdRef = useLatest(scratchConnectionId);
  useRegisterCommands(
    [
      {
        // The tab strip's `+ Script`, which names no Connection when none is
        // focused and several are open.
        id: 'tab.new.script',
        title: 'New script tab',
        group: 'workspace',
        keywords: ['mongosh', 'shell', 'javascript'],
        when: (ctx) => ctx.pathname === '/workspace',
        disabledReason: () => (scratchConnectionIdRef.current ? null : 'Open a tab on the Connection first'),
        perform: () => {
          const connectionId = scratchConnectionIdRef.current;
          if (connectionId) void tabsRef.current.openScript({ connectionId });
        },
      },
      {
        // The navigator's database menu's Create collection, on the tab's database.
        id: 'collection.create',
        title: 'Create collection…',
        group: 'workspace',
        keywords: ['new', 'add'],
        when: () => activeCollectionRef.current !== null,
        perform: () => {
          const a = activeCollectionRef.current;
          if (a) requestNavigatorDialog({ connectionId: a.connectionId, dbName: a.dbName, dialog: 'createCollection' });
        },
      },
      {
        // The Run menu's Explain › queryPlanner, disabled when Run is.
        id: 'query.explain',
        title: 'Explain query',
        group: 'query',
        keywords: ['plan', 'index', 'performance'],
        when: () =>
          activeCollectionRef.current !== null &&
          (activeCollectionRef.current.state.activeView ?? 'documents') === 'documents',
        disabledReason: () => {
          const a = activeCollectionRef.current;
          if (!a) return null;
          // The Connect pane stands in for the query bar: nothing would answer.
          const conn = focusedConnectionRef.current;
          if (isKnownNotConnected(conn)) return `Connect to ${conn?.name ?? 'the connection'} first`;
          if (queryRunner.isRunning(a.id)) return 'A query is running';
          return findProblem(a.state);
        },
        perform: () => {
          const a = activeCollectionRef.current;
          if (a) requestTab('explain', a.id);
        },
      },
      {
        // The Indexes section's `+ New index`.
        id: 'index.create',
        title: 'Create index…',
        group: 'view',
        keywords: ['new', 'add', 'structure'],
        when: () => activeCollectionRef.current !== null,
        // A view's Indexes section shows its note in place of `+ New index`.
        disabledReason: () => (activeIsView ? "This is a view, so indexes can't be created here" : null),
        perform: () => openCreateIndex(null),
      },
    ],
    [requestNavigatorDialog, openCreateIndex, queryRunner.isRunning, activeIsView],
  );

  // Replaces the filter of the tab in front, shows its documents and runs.
  const showDocumentsFor = React.useCallback(
    (text: string) => {
      const now = activeCollectionRef.current;
      if (!now) return;
      // One undo step in the drawer's own history, whether or not it is open.
      recordFilterStep(now.id, {
        to: text,
        from: { queryRaw: now.state.queryRaw, filterDraft: now.state.filterDraft },
      });
      // The result shows on Documents only; the switch must not auto-run as well.
      if ((now.state.activeView ?? 'documents') !== 'documents') {
        skipAutoRunRef.current = now.id;
        tabsRef.current.setActiveView(now.id, 'documents');
      }
      const patch = { queryRaw: text, filterDraft: undefined };
      tabsRef.current.patchCollectionState(now.id, patch);
      void run(patch, undefined, onUserRun);
    },
    [activeCollectionRef, tabsRef, run, onUserRun],
  );

  // `⌘K`, paste a document's `_id`: filter the tab in front to it. The row
  // exists only for that query, and only with a collection tab in front.
  useRegisterCommands(
    [
      {
        id: 'query.find-pasted-id',
        title: 'Find _id',
        group: 'query',
        when: () => activeCollectionRef.current !== null,
        perform: () => {},
        forQuery: (query) => {
          const a = activeCollectionRef.current;
          const value = parsePastedObjectId(query);
          if (!a || !value) return null;
          return {
            title: `Find _id ${value} in ${a.dbName}.${a.collection}`,
            subtitle: 'Replaces the filter and runs it · Undo puts the old filter back',
            emphasis: value,
            perform: () => showDocumentsFor(JSON.stringify({ _id: { $oid: value } })),
          };
        },
      },
    ],
    [showDocumentsFor],
  );

  // Keyboard shortcuts
  React.useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      const origin = e.target instanceof HTMLElement ? e.target : null;
      // ⌥1–⌥4 (W01 §14.11): the code, since Option-digit types a character on
      // a Mac. Left alone in a text field, where that character is the point.
      // The Agents tab in front hides the stored one: its view keys are not this page's.
      const agentsFront = agentsTabRef.current.open && agentsTabRef.current.focused;
      if (e.altKey && !mod && !e.shiftKey && /^Digit[1234]$/.test(e.code)) {
        if (agentsFront) return;
        const a = activeCollectionRef.current;
        if (!a || origin?.closest('[role="dialog"], [role="alertdialog"], input, textarea, select, [contenteditable="true"]')) return;
        e.preventDefault();
        tabs.setActiveView(a.id, (['documents', 'aggregation', 'structure', 'live'] as const)[Number(e.code.slice(5)) - 1]!);
        return;
      }
      if (!mod) return;
      // Grouped-by-connection order, matching what's on screen (not stored order),
      // with the Agents tab last where it is drawn (X30 §4).
      const agents = agentsTabRef.current;
      const ids = stripOrder(
        groupTabsByConnection(tabs.tabs).flatMap((g) => g.tabs.map((t) => t.id)),
        agents.open,
      );
      const focusedId = agents.open && agents.focused ? AGENTS_TAB_ID : tabs.activeId;
      const focusTab = (id: string) => {
        if (id === AGENTS_TAB_ID) {
          agents.show();
          return;
        }
        agents.unfocus();
        void tabs.setActive(id);
      };
      if (e.key.toLowerCase() === 'a' && e.shiftKey && !e.altKey) {
        // ⌘⇧A (X30 §2): the sidebar's mode, and focus into the sidebar; never under a dialog.
        if (origin?.closest('[role="dialog"], [role="alertdialog"]')) return;
        e.preventDefault();
        changeSidebarMode(sidebarModeRef.current === 'agents' ? 'databases' : 'agents', { focusSidebar: true });
      } else if (e.key === '`' && e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) {
        // The Console (W11 §8.2): from anywhere in the workspace outside a dialog.
        if (origin?.closest('[role="dialog"], [role="alertdialog"]') || !focusedConnectionRef.current) return;
        e.preventDefault();
        setShellOpen((v) => !v);
      } else if (e.key.toLowerCase() === 't') {
        e.preventDefault();
        // ⇧ held: the key reads 'T'. ⌘⇧T reopens, ⌘T opens (W01 §14.8).
        // A dialog's own focus keeps ⌘⇧T: reopening behind it would be missed.
        if (e.shiftKey) {
          if (!origin?.closest('[role="dialog"], [role="alertdialog"]')) void reopenClosed();
        }
        else setNewTabOpen(true);
      } else if (e.key.toLowerCase() === 'b') {
        // A dialog has no ⌘B handler, so the event bubbles here — must not
        // toggle a panel behind an open modal. `instanceof`, not a cast:
        // a window/document-dispatched keydown's target may lack `closest`.
        if (origin?.closest('[role="dialog"], [role="alertdialog"]')) return;
        if (e.shiftKey) {
          // ⌘⇧B: the Query Builder, on Documents only (W01 §14.11).
          if (agentsFront) return;
          const a = activeCollectionRef.current;
          if (!a || (a.state.activeView ?? 'documents') !== 'documents') return;
          e.preventDefault();
          toggleBuilderWithFocus();
        } else if (!e.altKey) {
          e.preventDefault();
          panelPrefsRef.current.toggleSidebar();
        }
      } else if (e.key.toLowerCase() === 'l' && !e.shiftKey && !e.altKey) {
        // ⌘L: the filter, from anywhere in the Documents view outside a dialog.
        const a = activeCollectionRef.current;
        if (origin?.closest('[role="dialog"], [role="alertdialog"]')) return;
        if (!a || (a.state.activeView ?? 'documents') !== 'documents') return;
        // Ctrl+L already handled below (the Console clears its output) is not ours to take.
        if (e.defaultPrevented) return;
        e.preventDefault();
        document.getElementById('query-bar-filter')?.focus();
      } else if (e.key === 'w') {
        e.preventDefault();
        // The Agents tab first: the stored tab behind it is not the one in front. Closing it leaves the mode.
        if (agents.open && agents.focused) agents.close();
        else if (tabs.activeId) void closeTabGuarded(tabs, tabs.activeId);
      } else if (e.key === 'Alt' || e.key === 'Option') {
        // noop
      } else if (e.altKey && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
        e.preventDefault();
        const next = steppedTab(ids, focusedId, e.key === 'ArrowRight' ? 1 : -1);
        if (next) focusTab(next);
      } else if (/^[1-9]$/.test(e.key)) {
        const id = nthTab(ids, Number(e.key));
        if (id) {
          e.preventDefault();
          focusTab(id);
        }
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [tabs, activeCollectionRef, toggleBuilderWithFocus, reopenClosed, focusedConnectionRef, panelPrefsRef, agentsTabRef, sidebarModeRef, changeSidebarMode]);

  const handlePick = async (input: {
    connectionId: string;
    dbName: string;
    collection: string;
    initialView: CollectionView;
  }) => {
    setNewTabOpen(false);
    if (input.initialView !== 'aggregation') {
      const tab = await tabs.openCollection({
        connectionId: input.connectionId,
        dbName: input.dbName,
        collection: input.collection,
      });
      if (tab.state.activeView !== input.initialView) {
        tabs.setActiveView(tab.id, input.initialView);
      }
    } else {
      await tabs.openAggregation({
        connectionId: input.connectionId,
        dbName: input.dbName,
        collection: input.collection,
      });
    }
  };

  // Touch-used + connect, no tab: opening one would mean guessing a Database
  // and Collection. Not guarded on "already connected" — re-clicking retries
  // an errored Connection, and a re-connect must rebuild the client after edits.
  const openConnection = React.useCallback((id: string) => {
    markConnectionUsed(id);
    // The status event drives the UI; the log keeps the cause.
    void api.mongo.connect(id).catch((err) => logFailure('connect', err));
  }, []);

  // The same action from an Agents surface (toast, Needs you, Home): the
  // Connection pane that would show a failed connect is not on screen there, so
  // the failure is said in a notification as well. A failed connect resolves
  // with an `error` status (main swallows it); only an IPC failure rejects.
  const openConnectionFromAgents = React.useCallback(
    (id: string) => {
      const fail = (reason: string) => {
        const name = connectionsRef.current.find((c) => c.id === id)?.name ?? 'the connection';
        notify.error(`Could not open ${name}. ${reason}`);
      };
      markConnectionUsed(id);
      void api.mongo.connect(id).then(
        (runtime) => {
          if (runtime.status === 'error') fail(runtime.errorMessage ?? 'The connection failed.');
        },
        (err) => {
          logFailure('connect', err);
          fail(getErrorMessage(err, 'The connection failed.'));
        },
      );
    },
    [connectionsRef],
  );

  // Only the Focused Tab's own Connection auto-connects on launch; every
  // other Connection with tabs stays Dormant, keeping launch fast. Fires at
  // most once, guarded on isConnectionActive so an already-connecting/-connected one isn't re-kicked.
  // "Connect on launch" off leaves it Dormant too, behind its pane's Connect button (#901).
  const launchConnectRef = React.useRef(false);
  React.useEffect(() => {
    if (launchConnectRef.current) return;
    if (tabs.loading || connectionsLoading || !prefsReady) return;
    launchConnectRef.current = true;
    if (connectOnLaunch && focusedConnection && !isConnectionActive(focusedConnection.status)) {
      openConnection(focusedConnection.id);
    }
  }, [tabs.loading, connectionsLoading, prefsReady, connectOnLaunch, focusedConnection, openConnection]);

  // A closed tab takes its sampled values (W16 §17) and its live tail (W21 §1) with it.
  React.useEffect(() => {
    if (tabs.loading) return;
    const ids = tabs.tabs.map((t) => t.id);
    retainSchemaValues(ids);
    retainLiveFeeds(ids);
  }, [tabs.tabs, tabs.loading]);

  // Closes one Connection's tabs, surfacing a title on failure rather than
  // swallowing it. Shared by disconnect and delete confirmation flows.
  const closeTabsForConnection = React.useCallback(
    (id: string, errorTitle: string) =>
      tabsRef.current.closeForConnection(id).catch((err: unknown) => {
        notify.error(isIpcError(err) ? err.message : String(err), { title: errorTitle });
      }),
    [tabsRef],
  );

  // C05 §11: the server screen is a tab, one per Connection.
  const openServerTab = React.useCallback(
    (id: string, section?: ServerSection) => {
      tabsRef.current.openServer({ connectionId: id, section }).catch((err: unknown) => {
        notify.error(isIpcError(err) ? err.message : String(err), { title: 'Could not open the server overview' });
      });
    },
    [tabsRef],
  );
  const openConnectionScreen = React.useCallback((id: string) => openServerTab(id), [openServerTab]);

  const connectionDialogs = useConnectionDialogs({
    connections,
    tabsRef,
    closeTabsForConnection,
    refreshConnections,
    removeConnectionLocal,
    openConnection,
    openConnectionScreen,
  });
  const {
    requestDisconnect,
    openEditConnectionModal,
    openDeleteConnectionModal,
    openConnectionTable,
    openAddConnectionModal,
  } = connectionDialogs;

  // A full conn.list() refetch, not scoped to one Connection, registered
  // here for the Data View. Each Connection's own actions are registered
  // separately by ConnectionPaletteCommands, as a Connection object.
  useRegisterCommands(
    [
      {
        id: 'connection.refresh',
        title: 'Refresh connection',
        group: 'connection',
        keywords: ['reload', 'sync'],
        when: (ctx) => ctx.pathname === '/workspace',
        perform: () => { void refreshConnections(); },
      },
    ],
    [refreshConnections],
  );

  // One Tab object per open tab (X07 §13.5), with the tab strip's own
  // handlers. Keyed on what the objects show, so a filter edit on a tab, which
  // replaces the tab list, does not re-register them.
  const tabObjectsKey = tabs.tabs
    .map((tab) => [tab.id, tabLabel(tab), tab.connectionId, tab.kind === 'collection' ? tab.dbName : '', tab.pinned].join('\u0000'))
    .join('\u0001');
  const connectionNamesKey = connections.map((c) => `${c.id}\u0000${c.name}`).join('\u0001');
  const tabObjects = React.useMemo(
    (): PaletteObject[] =>
      // eslint-disable-next-line react-hooks/refs
      tabs.tabs.map((tab) =>
        tabObject({
          tab,
          connectionName: connections.find((c) => c.id === tab.connectionId)?.name,
          activate: (id) =>
            activateTab(
              {
                tabs: tabsRef.current,
                connections: connectionsRef.current,
                recordSessionEvent: hints.recordSessionEvent,
                openConnection,
              },
              id,
            ),
          close: (id) => closeTabGuarded(tabsRef.current, id),
          setPinned: (id, pinned) => tabsRef.current.setPinned(id, pinned),
        }),
      ),
    // Keyed on what the objects show, not on the tab list's identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [tabObjectsKey, connectionNamesKey, tabsRef, connectionsRef, hints.recordSessionEvent, openConnection],
  );
  useRegisterObjects(tabObjects, [tabObjects]);

  // A saved query or pipeline (X07 §13.5): Open loads it into its
  // collection's tab as the saved list's Run here does, Run runs it too; a
  // pipeline opens as the saved list opens one.
  const openSaved = React.useCallback(
    async (saved: SavedQuerySummary, runIt: boolean) => {
      const t = tabsRef.current;
      // A Connection that is not connected shows its Connect pane in the tab:
      // a run asked of it would wait and fire on its own once connected. It
      // opens, and says to connect first, as Export… does; nothing is queued.
      const conn = connectionsRef.current.find((c) => c.id === saved.connectionId);
      if (runIt && isKnownNotConnected(conn)) {
        notify.info(`Connect to ${conn?.name ?? 'the connection'} first, then run.`);
        runIt = false;
      }
      if (saved.kind === 'script') {
        const tab = await openSavedScript(t, saved);
        if (!tab || !runIt) return;
        // What would run is the tab's text, which is not what was saved.
        if (scriptUnsaved(tab.state)) {
          notify.info(`“${saved.name}” is open with unsaved changes. Review it, then run it.`);
          return;
        }
        // The tab's own Run, so its confirmation of a destructive script applies.
        requestTab('runScript', tab.id);
        return;
      }
      if (saved.kind === 'aggregation') {
        const before = t.tabs;
        const tab = await openSavedPipeline(t, saved);
        // The open's stages land with the next render: a run asked now would
        // run the pipeline the tab showed before.
        if (tab && runIt) {
          pendingSavedRef.current = { kind: 'runPipeline', tabId: tab.id, savedId: saved.id, before };
          setPendingSavedTick((n) => n + 1);
        }
        return;
      }
      const full = await api.saved.get({ id: saved.id });
      const tab = await t.openCollection({
        connectionId: saved.connectionId,
        dbName: saved.dbName,
        collection: saved.collection,
        reuseExisting: true,
      });
      pendingSavedRef.current = {
        kind: 'saved',
        tabId: tab.id,
        payload: full.payload as unknown as LegacySavedFindPayload,
        run: runIt,
      };
      setPendingSavedTick((n) => n + 1);
    },
    [tabsRef, connectionsRef, setPendingSavedTick],
  );
  // Applies the pending load once its tab is in the tab state, as the saved
  // list's Run here does, without the run unless asked.
  React.useEffect(() => {
    const pending = pendingSavedRef.current;
    if (!pending) return;
    const tab = tabs.tabs.find((x) => x.id === pending.tabId);
    if (tab?.kind !== 'collection') return;
    if (pending.kind === 'runPipeline') {
      if (tabs.tabs === pending.before || tab.state.aggregation?.savedId !== pending.savedId) return;
      pendingSavedRef.current = null;
      requestTab('runPipeline', tab.id);
      return;
    }
    pendingSavedRef.current = null;
    if (pending.kind === 'hold') {
      // Stored with the tab, so it holds across tab switches and a relaunch until the user's first Run. A tab
      // that has run, or is running, has nothing to hold: marking it would only stop its next restore.
      if (!tab.state.lastRun && !isRunning(tab.id)) tabs.patchCollectionState(tab.id, { heldUnrun: true });
      return;
    }
    if (pending.kind === 'rename') {
      // The Saved list's own inline rename, in the Filter Bar row's popover,
      // which opens on the request.
      if ((tab.state.activeView ?? 'documents') !== 'documents') {
        skipAutoRunRef.current = tab.id;
        tabs.setActiveView(tab.id, 'documents');
      }
      requestSavedRename(tab.id, pending.savedId);
      return;
    }
    if (pending.kind === 'filter') {
      // The filter drawer takes the request as an edit of its own: shown, on
      // its Filter tab, with nothing run.
      if ((tab.state.activeView ?? 'documents') !== 'documents') {
        skipAutoRunRef.current = tab.id;
        tabs.setActiveView(tab.id, 'documents');
      }
      if (tab.state.activeBuilderTab !== 'Builder') tabs.patchCollectionState(tab.id, { activeBuilderTab: 'Builder' });
      expandBuilder();
      requestFilter(tab.id, pending.request);
      return;
    }
    const patch = hydrateFindPayload(pending.payload, tab.state.builder);
    // The switch would re-fire the auto-run: a saved `{}` would run on Open,
    // and on Run once more, cancelling the explicit run below.
    if ((tab.state.activeView ?? 'documents') !== 'documents') {
      skipAutoRunRef.current = tab.id;
      tabs.setActiveView(tab.id, 'documents');
    }
    // The draft belongs to the filter being replaced: drop it with it.
    tabs.patchCollectionState(tab.id, { ...patch, filterDraft: undefined, ...(pending.agentSeeded ? { agentSeeded: true } : {}) });
    // The saved list's `onLoaded`: clears the query bar's held complaints and reseeds the drawer.
    setSavedLoadGen((n) => n + 1);
    if (pending.run) void run(patch, { ...tab, state: { ...tab.state, ...patch } }, onUserRun);
  }, [tabs, pendingSavedTick, run, onUserRun, isRunning, expandBuilder]);
  /** Opens a collection's tab, reused when it has one, with no automatic run before `onOpen` has set what holds it. */
  const openUnrun = React.useCallback(
    async (target: { connectionId: string; dbName: string; collection: string }, onOpen: (tab: { id: string }) => void) => {
      unrunOpensRef.current += 1;
      try {
        onOpen(await tabsRef.current.openCollection({ ...target, reuseExisting: true }));
      } catch (e) {
        setUnrunOpenFailures((n) => n + 1);
        throw e;
      } finally {
        unrunOpensRef.current -= 1;
      }
    },
    [tabsRef, setUnrunOpenFailures],
  );
  // X30 §5.2 Open as query: an Agent's find or count lands in its collection's
  // tab through the saved-query load, without the run; a pipeline opens on the
  // Aggregation view, which never runs by itself. The user reads it and runs it.
  const openAgentQuery = React.useCallback(
    async (seed: QuerySeed) => {
      const t = tabsRef.current;
      const target = { connectionId: seed.connectionId, dbName: seed.database, collection: seed.collection };
      try {
        if (seed.kind === 'aggregate') {
          const opened = await t.openAggregation({ ...target, initialState: { stages: seed.stages, activeStageId: null, dirty: true } });
          // Marks the pipeline for the strip's Agent tag; its first Run clears it.
          if (opened) t.patchAggregationState(opened.id, { agentSeeded: true });
          return true;
        }
        await openUnrun(target, (tab) => {
          // From here on the tab runs only on the user's Run; the load below marks it so for good.
          if (restoredTabRef.current === tab.id) restoredTabRef.current = null;
          pendingSavedRef.current = { kind: 'saved', tabId: tab.id, payload: findSeedPayload(seed), run: false, agentSeeded: true };
          setPendingSavedTick((n) => n + 1);
        });
        return true;
      } catch (e) {
        notify.error(getErrorMessage(e, String(e)), { title: 'Could not open the query' });
        return false;
      }
    },
    [tabsRef, openUnrun, setPendingSavedTick],
  );
  // A collection opened from an Agent surface (X30 §5.2) or from a link (X32 §6): its tab, reused when it
  // has one, held back from the automatic first find: neither carries a query.
  const openLinkedCollection = React.useCallback(
    (target: CollectionTarget) => {
      openUnrun({ connectionId: target.connectionId, dbName: target.database, collection: target.collection }, (tab) => {
        pendingSavedRef.current = { kind: 'hold', tabId: tab.id };
        setPendingSavedTick((n) => n + 1);
      }).catch((e: unknown) => notify.error(getErrorMessage(e, String(e)), { title: 'Could not open the collection' }));
    },
    [openUnrun, setPendingSavedTick],
  );
  // X32 §6: a `latelier://` link lands once Connections and tabs have loaded.
  // Main holds the link; the mount and each ping take it, so it lands once.
  // Landing only navigates: no path here connects, runs or changes anything.
  const linkLanding = useLatest<AppLinkLanding>({
    connections,
    revealConnection: (id) => {
      changeSidebarMode('databases');
      // A Saved Connection (closed, no tab) has no root to reveal unless pinned (X16 §4.2): its server
      // overview tab gives it one, and shows it as not connected with its own Connect.
      const status = connectionsRef.current.find((c) => c.id === id)?.status;
      const hasRoot = status === 'connected' || status === 'connecting' || status === 'error' || connectionsWithTabs.has(id);
      if (hasRoot) {
        revealConnectionRoot(id);
        return;
      }
      tabsRef.current.openServer({ connectionId: id }).then(
        () => revealConnectionRoot(id),
        (err: unknown) => notify.error(getErrorMessage(err, String(err)), { title: 'Could not open the server overview' }),
      );
    },
    openCollection: (target) => {
      changeSidebarMode('databases');
      openLinkedCollection(target);
    },
    showAgentsPage,
    findSession: async (id) => {
      const detail = await api.agentAccess.getSession({ id });
      return detail === null ? null : { tokenId: detail.session.tokenId, tokenName: detail.session.tokenName };
    },
    proposalIsOpen: async (id) => (await readOpenProposals()).some((p) => p.id === id),
    info: (message) => notify.info(message),
    error: (message) => notify.error(message),
  });
  const [linkPings, setLinkPings] = React.useState(0);
  React.useEffect(() => api.app.onOpenLink(() => setLinkPings((n) => n + 1)), []);
  React.useEffect(() => {
    if (connectionsLoading || tabs.loading) return;
    api.app
      .takePendingLink()
      .then((link) => (link === null ? undefined : landAppLink(link, linkLanding.current)))
      .catch((err: unknown) => notify.error(getErrorMessage(err, 'The link could not be followed.'), { title: "Could not follow the L'Atelier link" }));
  }, [linkPings, connectionsLoading, tabs.loading, linkLanding]);

  // Rename… opens the collection's Saved list, or the script's, with the entry in its rename
  // input. A Connection that is not connected shows its Connect pane instead.
  const renameSaved = React.useCallback(
    async (saved: SavedQuerySummary) => {
      const conn = connectionsRef.current.find((c) => c.id === saved.connectionId);
      if (isKnownNotConnected(conn)) {
        notify.info(`Connect to ${conn?.name ?? 'the connection'} first, then rename.`);
        return;
      }
      if (saved.kind === 'script') {
        const script = await openSavedScript(tabsRef.current, saved);
        if (script) requestSavedRename(script.id, saved.id);
        return;
      }
      const tab = await tabsRef.current.openCollection({
        connectionId: saved.connectionId,
        dbName: saved.dbName,
        collection: saved.collection,
        reuseExisting: true,
      });
      pendingSavedRef.current = { kind: 'rename', tabId: tab.id, savedId: saved.id };
      setPendingSavedTick((n) => n + 1);
    },
    [connectionsRef, tabsRef, setPendingSavedTick],
  );
  const removeSaved = React.useCallback(async (saved: SavedQuerySummary) => {
    if (!(await confirmDeleteSaved(saved))) return;
    await api.saved.delete({ id: saved.id });
    if (saved.kind === 'script') unlinkOpenScript(tabsRef.current, saved.id);
    else unlinkOpenPipelines(tabsRef.current, saved.id);
    setSavedRefreshKey((n) => n + 1);
  }, [tabsRef]);
  // The Script tab's Saved scripts list (W20 §3.3).
  const savedScripts = React.useMemo(
    (): SavedScriptActions => ({
      open: (saved) => void openSavedScript(tabsRef.current, saved),
      renamed: (saved, name) => renameOpenScript(tabsRef.current, saved.id, name),
      deleted: (saved) => unlinkOpenScript(tabsRef.current, saved.id),
    }),
    [tabsRef],
  );

  // Acts on an `openConnection` nav-state hint (from DetailPanel or the
  // command palette, both mounted where they can't reach this component
  // directly) and opens the collection it optionally names. Runs once per
  // navigation — state is cleared immediately so back/forward doesn't replay it.
  const navState = location.state as
    | {
        openConnectionId?: string;
        openCollection?: { dbName: string; collection: string };
        deleteConnectionId?: string;
        editConnectionId?: string;
        disconnectConnectionId?: string;
        openServer?: { connectionId: string; section?: ServerSection };
      }
    | null;
  const openConnectionId = navState?.openConnectionId ?? null;
  const openCollectionFromNav = navState?.openCollection ?? null;
  React.useEffect(() => {
    if (!openConnectionId) return;
    void navigate(location.pathname, { replace: true, state: null });
    openConnection(openConnectionId);
    if (!openCollectionFromNav) {
      // Deferred, like the navigator's other reveals: this effect may not set state itself.
      queueMicrotask(() => revealConnectionRoot(openConnectionId));
      return;
    }
    void tabsRef.current
      .openCollection({
        connectionId: openConnectionId,
        dbName: openCollectionFromNav.dbName,
        collection: openCollectionFromNav.collection,
      })
      .catch((err: unknown) => {
        notify.error(isIpcError(err) ? err.message : String(err), {
          title: 'Could not open the collection',
        });
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openConnectionId]);

  // Same nav-state handoff as openConnectionId, for the palette's Connection
  // actions (mounted where they can't call these modal-openers directly).
  // Held until connectionsLoading clears — acting before `connections` first
  // loads would silently drop the intent.
  const deleteConnectionId = navState?.deleteConnectionId ?? null;
  const editConnectionId = navState?.editConnectionId ?? null;
  const disconnectConnectionId = navState?.disconnectConnectionId ?? null;
  // `openDeleteConnectionModal` counts the Connection's open tabs to word its
  // dialog and refuses while they are still loading: wait for them too, or the
  // intent is cleared and dropped.
  React.useEffect(() => {
    if (!deleteConnectionId || connectionsLoading || tabs.loading) return;
    void navigate(location.pathname, { replace: true, state: null });
    openDeleteConnectionModal(deleteConnectionId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deleteConnectionId, connectionsLoading, tabs.loading]);
  React.useEffect(() => {
    if (!editConnectionId || connectionsLoading) return;
    void navigate(location.pathname, { replace: true, state: null });
    openEditConnectionModal(editConnectionId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editConnectionId, connectionsLoading]);
  // The palette's server actions and `/connections/:id` hand over the same
  // way. An id that matches no saved Connection lands here as C05 §11.3's
  // not-found toast.
  const openServerIntent = navState?.openServer ?? null;
  React.useEffect(() => {
    if (!openServerIntent || connectionsLoading || tabs.loading) return;
    void navigate(location.pathname, { replace: true, state: null });
    if (!connections.some((c) => c.id === openServerIntent.connectionId)) {
      notify.error('This connection no longer exists.');
      return;
    }
    openServerTab(openServerIntent.connectionId, openServerIntent.section);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openServerIntent, connectionsLoading, tabs.loading]);
  // `requestDisconnect` counts the Connection's open tabs to word its dialog,
  // and refuses while the tabs are still loading: wait for them too.
  React.useEffect(() => {
    if (!disconnectConnectionId || connectionsLoading || tabs.loading) return;
    void navigate(location.pathname, { replace: true, state: null });
    requestDisconnect(disconnectConnectionId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [disconnectConnectionId, connectionsLoading, tabs.loading]);

  // ⌘E opens the Connections table from anywhere in the Data View, not only
  // from inside the Switcher (which handles its own ⌘E and stops it there).
  // Two places keep ⌘E: an open dialog, and an Aggregation tab, where it is
  // Explain. Ctrl counts too, outside text fields.
  React.useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey) return;
      if (e.key !== 'e' && e.key !== 'E') return;
      const origin = e.target instanceof HTMLElement ? e.target : null;
      if (origin?.closest('[role="dialog"], [role="alertdialog"]')) return;
      // In a text field a bare Ctrl+E is macOS's end-of-line (CodeMirror's
      // too); there only ⌘ opens the table.
      if (!e.metaKey && origin?.closest('input, textarea, [contenteditable]')) return;
      if (activeCollectionRef.current?.state.activeView === 'aggregation') return;
      e.preventDefault();
      // Focus goes back to wherever the user was when the table closes.
      openConnectionTable('', origin);
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [activeCollectionRef, openConnectionTable]);

  // Shared by both ConnectionSwitcher instances so they can't drift apart.
  const switcherProps = {
    connections,
    onSwitch: openConnection,
    onManage: openConnectionScreen,
    onDisconnect: requestDisconnect,
    onEdit: openEditConnectionModal,
    onDelete: openDeleteConnectionModal,
    onExpand: openConnectionTable,
    onAdd: openAddConnectionModal,
  };

  // A click on a First step (X06 §9) shows the way; only doing it ticks it.
  const onFirstStep = (id: FirstStepId): string | null => {
    const step = FIRST_STEPS.find((s) => s.id === id)!;
    if (id === 'open-collection' || (step.needsCollection && !collectionOnScreen)) {
      focusNavigator();
      return id === 'open-collection'
        ? 'Choose a collection in the navigator.'
        : `${step.label} needs an open collection. Choose one in the navigator.`;
    }
    if (id === 'find-action') {
      palette.open();
      return null;
    }
    if (id !== 'preview-stage') selectActiveView('documents');
    hints.request(step.hint!);
    return null;
  };

  const welcome = !connectionsLoading && connections.length === 0;

  const timeZone = useTimeZone();
  const agentsNames = { tokens: agentAccess?.tokens ?? [], sessions: agentAccess?.sessions ?? [], now: agentsNow, timeZone };
  const agentsShell = {
    mode: sidebarMode,
    onMode: (mode: SidebarMode) => changeSidebarMode(mode),
    needsYou: needsYouCount(agentAccess, openProposals.list, openNoteProposals.list),
    sidebar: (
      <AgentsSidebar state={agentAccess} page={agentsTab.open ? agentsTab.page : null} onNavigate={agentsTab.show} />
    ),
    tab: agentsTab.open
      ? {
          label: agentsTabLabel(agentsTab.page, agentsNames),
          shortLabel: agentsTabShortLabel(agentsTab.page, agentsNames),
          focused: agentsTab.focused,
          onActivate: () => agentsTab.show(),
          onClose: agentsTab.close,
        }
      : null,
    onStoredTabFocus: agentsTab.unfocus,
  };
  const agentsView = agentsFocused ? (
    <AgentsTab
      page={agentsTab.page}
      state={agentAccess}
      stateFailed={agentAccessFailed}
      onRetryState={retryAgentAccess}
      connections={connections}
      onNavigate={agentsTab.show}
      onRefine={agentsTab.refine}
      views={agentsTab.views}
      onViewChange={agentsTab.setView}
      openConnection={openConnectionFromAgents}
      connectDrafts={agentsTab.connectDrafts}
      onConnectAction={agentsTab.connectAction}
      activity={connectionActivity}
      onRetryActivity={retryConnectionActivity}
      onOpenQuery={openAgentQuery}
      onOpenCollection={openLinkedCollection}
      breadcrumb={agentsFocused ? agentsBreadcrumb(agentsTab.page, agentsNames) : null}
    />
  ) : null;

  // mode="static" (CSS grid), not the default "fixed" (position: fixed) —
  // the Electron viewport is exactly 100vh and inner panes rely on
  // flex + overflow: hidden, which fixed positioning doesn't tolerate.
  return (
    <AppShell
      mode="static"
      // The navigator runs the window's full height, title-bar row included;
      // the header (the tab strip) and the footer (the status bar) take only
      // the main column (W01 §16.7).
      layout="alt"
      // Nothing saved is the welcome canvas: its 40px bar, and no tab strip, navigator or status bar.
      header={{ height: welcome ? 40 : 44 }}
      // The status bar (W01 §14.6), drawn after PanelBody under the same condition.
      footer={connections.length > 0 ? { height: 24 } : undefined}
      navbar={{
        // Manual width, not Mantine's `collapsed` flag: the strip's sidebar
        // toggle is the expand affordance, so collapsed is no width.
        width: welcome || sidebarCollapsed ? 0 : leftWidth,
        // Must be truthy or Mantine's static-mode navbar CSS vars never emit,
        // pushing the navbar below Main in grid auto-placement.
        breakpoint: 'xs',
      }}
      padding={0}
      withBorder={false}
      style={{
        height: '100vh',
        // Each pane owns its own scroll region; Mantine's default `overflow:
        // auto` here would scroll the whole shell as one unit instead.
        overflow: 'hidden',
        background: T.bg,
        color: T.text,
      }}
    >
      <ShellSection
        connectionsWithTabs={connectionsWithTabs}
        focusedConnection={focusedConnection}
        switcherProps={switcherProps}
        settings={settings}
        palette={palette}
        shellOpen={shellOpen}
        setShellOpen={setShellOpen}
        tabs={tabs}
        connections={connections}
        connectionsLoading={connectionsLoading}
        active={active}
        scratchConnectionId={scratchConnectionId}
        onOpenCollectionPicker={() => setNewTabOpen(true)}
        hints={hints}
        openConnection={openConnection}
        panelPrefs={panelPrefs}
        connectionDialogs={connectionDialogs}
        navigatorData={navigatorData}
        onOpenReferences={() => setRefEditorOpen(true)}
        navigatorDialogRequest={navigatorDialogRequest}
        onFirstStep={onFirstStep}
        onNavigatorDialogHandled={clearNavigatorDialog}
        navigatorRevealRequest={navigatorRevealRequest}
        setNavigatorRevealRequest={setNavigatorRevealRequest}
        builderToggle={{
          // Shown, not just preferred: off Documents the panel is shut whatever the pref says.
          open: !!activeCollection && !builderShut,
          // With no collection on Documents there is no panel to open, only a pref to flip.
          available: !!activeCollection && activeView === 'documents',
          onToggle: toggleBuilder,
        }}
        agents={agentsShell}
      />

      <PanelBody
        externalLoadGen={savedLoadGen}
        panelPrefs={panelPrefs}
        collectionTabActions={collectionTabActions}
        documentDialogs={documentDialogs}
        refDrawer={{
          refStack, setRefStack,
          refDrawerPinned, setRefDrawerPinned,
          refEditorOpen, setRefEditorOpen,
          refHover, handleRefHover, handleRefHoverLeave, handleRefOpen,
        }}
        tabs={tabs}
        referenceRules={referenceRules}
        shellOpen={shellOpen}
        setShellOpen={setShellOpen}
        focusedConnection={focusedConnection}
        initialLoadPending={initialLoadPending}
        anyConnectionOpen={anyConnectionOpen}
        switcherProps={switcherProps}
        navigatorData={navigatorData}
        onSearchCollections={palette.openCollections}
        onAddSampleData={setSampleDataFor}
        onDatabaseChanged={(id, dbName) => void showDatabase(id, dbName)}
        active={active}
        openConnection={openConnection}
        onWelcomeSaved={(id) => void connectionDialogs.handleConnectionSaved(id, { connect: true })}
        activeScript={activeScript}
        savedScripts={savedScripts}
        collection={panelBodyCollection}
        dark={dark}
        builderPanelRef={builderPanelRef}
        toggleBuilder={toggleBuilder}
        structureInitialCreate={
          createIndexRequest?.tabId === activeCollection?.id ? createIndexRequest : null
        }
        onShowDocument={showDocumentsFor}
            onStructureInitialCreateConsumed={onCreateIndexConsumed}
        connectErrors={navigatorTree.connectErrors}
        agentsView={agentsView}
      />

      {/* After Main in the DOM; the grid draws it at the bottom either way. Not
          on the welcome canvas: with nothing saved there is nothing to state. */}
      {connections.length > 0 && (
        <AppShell.Footer aria-label="Status bar">
          <StatusBar
            connection={focusedConnection}
            agents={{ text: agentsStatusText(agentAccess?.sessions ?? [], agentReading), onOpen: () => showAgentsPage(HOME_PAGE) }}
          />
        </AppShell.Footer>
      )}

      {/* X30 §10.1: Agent requests in Databases mode, above the status bar. */}
      <AgentToastStack
        state={agentAccess}
        proposals={openProposals.list}
        proposalsLoaded={openProposals.loaded}
        noteProposals={openNoteProposals.list}
        noteProposalsLoaded={openNoteProposals.loaded}
        needsYouVisible={needsYouOnScreen(agentsFocused, agentsTab.page)}
        handlers={{
          onOpenConnection: openConnectionFromAgents,
          onViewSession: (item) =>
            showAgentsPage({ kind: 'session', sessionId: item.sessionId, agentName: item.agent }),
          onReview: (item) =>
            showAgentsPage(
              item.sessionId
                ? {
                    kind: 'session',
                    sessionId: item.sessionId,
                    agentName: item.agent,
                    tokenId: item.proposal.backers[0]?.tokenId ?? null,
                    proposalId: item.proposal.id,
                  }
                : { kind: 'home', proposalId: item.proposal.id },
            ),
          onOpenAgents: () => showAgentsPage(HOME_PAGE),
          onOpenQuery: openAgentQuery,
        }}
      />

      <FeatureHint
        id="agents.share"
        visible={agentsShareHint.visible}
        onDismiss={agentsShareHint.dismiss}
        onCta={() => showAgentsPage(HOME_PAGE)}
      />

      <FeatureHint
        id="startup.restore"
        visible={startupRestoreHint.visible}
        onDismiss={startupRestoreHint.dismiss}
        onCta={() => settings.open('editor')}
      />

      <DialogStack
        newTabOpen={newTabOpen}
        setNewTabOpen={setNewTabOpen}
        scratchConnectionId={scratchConnectionId}
        onPickNewTab={handlePick}
        documentDialogs={documentDialogs}
        connectionDialogs={connectionDialogs}
        connections={connections}
        activeCollection={activeCollection}
        focusedConnectionReadOnly={focusedConnection?.readOnly ?? false}
        openCollectionTab={openCollectionTab}
        refDrawer={{ refHover, refEditorOpen, setRefEditorOpen }}
        queryBarSaveOpen={queryBarSaveOpen}
        setQueryBarSaveOpen={setQueryBarSaveOpen}
        setSavedRefreshKey={setSavedRefreshKey}
        refsConfigureHint={refsConfigureHint}
        aggregationPreviewHint={aggregationPreviewHint}
        onOpenAggregation={() => selectActiveView('aggregation')}
        tabsPinHint={tabsPinHint}
        savedCreateHint={savedCreateHint}
        runExecuteHint={runExecuteHint}
      />
      {sampleDataConnection && (
        <AddSampleDataDialog
          connection={sampleDataConnection}
          onClose={() => setSampleDataFor(null)}
          onWritten={onSampleDataWritten}
        />
      )}
      <SavedPaletteObjects
        connectionId={focusedConnectionId}
        connectionName={focusedConnection?.name}
        refreshKey={savedRefreshKey}
        open={openSaved}
        rename={renameSaved}
        remove={removeSaved}
      />
    </AppShell>
  );
}

/**
 * One Saved object per saved query, pipeline and script of the focused Connection.
 * The list is one local read each time the palette opens (X07 §13.7 rule 5),
 * and again when a save or delete lands while it is open; never per
 * keystroke, never while it is closed. Its own component, so the palette
 * opening re-renders this and not the Workspace.
 */
function SavedPaletteObjects({
  connectionId,
  connectionName,
  refreshKey,
  open,
  rename,
  remove,
}: {
  connectionId: string | null;
  connectionName: string | undefined;
  refreshKey: number;
  open: (saved: SavedQuerySummary, run: boolean) => Promise<void>;
  rename: (saved: SavedQuerySummary) => Promise<void>;
  remove: (saved: SavedQuerySummary) => Promise<void>;
}) {
  const paletteOpen = usePaletteOpen();
  const [listed, setListed] = React.useState<{ connectionId: string; list: SavedQuerySummary[] } | null>(null);
  React.useEffect(() => {
    if (!paletteOpen || !connectionId) return;
    let live = true;
    api.saved.list({ connectionId }).then(
      (list) => {
        if (live) setListed({ connectionId, list });
      },
      (err: unknown) => logFailure('listing saved queries for the palette', err),
    );
    return () => {
      live = false;
    };
  }, [paletteOpen, connectionId, refreshKey]);
  const objects = React.useMemo(
    (): PaletteObject[] =>
      listed && listed.connectionId === connectionId
        ? listed.list.map((saved) => savedObject({ saved, connectionName, open, rename, remove }))
        : [],
    [listed, connectionId, connectionName, open, rename, remove],
  );
  useRegisterObjects(objects, [objects]);
  return null;
}


export default function Workspace() {
  const [dark, toggle] = useTheme();
  return (
      <DarkCtx.Provider value={dark}>
        <ThemeBridgeCtx.Provider value={{ dark, toggle }}>
          <WorkspaceInner />
        </ThemeBridgeCtx.Provider>
      </DarkCtx.Provider>
  );
}

const ThemeBridgeCtx = React.createContext<{ dark: boolean; toggle: () => void }>({
  dark: false,
  toggle: () => {},
});

// eslint-disable-next-line react-refresh/only-export-components
export function useWorkspaceThemeBridge() {
  return React.useContext(ThemeBridgeCtx);
}
