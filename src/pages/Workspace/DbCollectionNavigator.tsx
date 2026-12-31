import React from 'react';
import { ActionIcon, Button, Tooltip, VisuallyHidden } from '@mantine/core';
import { IconDots, IconPinFilled } from '@tabler/icons-react';
import {
  List,
  useDynamicRowHeight,
  useListRef,
  type ListImperativeAPI,
  type RowComponentProps,
} from 'react-window';
import type { CollectionInfo, DbInfo } from '@shared/ipc';
import type { ConnectionSummary, EffectiveNote, ProbeErrorCode } from '@shared/types';
import { api } from '../../api/atelier';
import { logFailure } from '../../utils/rendererLog';
import { copyToClipboard } from '../../utils/clipboard';
import { disconnectConnection } from '../../features/connections/disconnectConnection';
import { ShareMarker } from '../../features/agentAccess/ShareMarker';
import { AGENT_ACCESS_COPY } from '../../features/agentAccess/agentAccessCopy';
import { shareWithAgents, stopSharingWithAgents } from '../../features/agentAccess/useShareWithAgents';
import { copyConnectionString } from '../../features/connections/connectionRowMenu';
import { isDormant, isKnownNotConnected, markConnectionUsed } from '../../state/connections';
import { navigatorRoots } from './navigatorRoots';
import { ConnectionDot } from '../../features/connections/ConnectionDot';
import { ReadOnlyBadge } from '../../features/connections/ReadOnlyBadge';
import { usePinnedConnections } from '../../state/usePinnedConnections';
import { I } from '../../icons';
import { themeVars } from '../../theme/themeVars';
import type { ThemeVars as Theme } from '../../theme/themeVars';
import {
  ContextMenu,
  type ContextMenuItem,
} from '../../components/ContextMenu';
import { RowTooltip } from '../../components/RowTooltip';
import { CreateCollectionDrawer } from './CreateCollectionDrawer';
import { RenameCollectionModal } from './RenameCollectionModal';
import { NoteEditDialog } from '../../features/notes/NoteEditDialog';
import { noteFor } from '../../features/notes/noteLookup';
import { useConnectionNotes } from '../../features/notes/notesStore';
import { ModifyViewModal } from './ModifyViewModal';
import { SaveAsViewModal } from './Aggregation/SaveAsViewModal';
import { ImportDialog } from './ImportDialog';
import { DropCollectionConfirm } from './DropCollectionConfirm';
import { DropDatabaseConfirm } from './DropDatabaseConfirm';
import { useNavigatorDialogs } from './useNavigatorDialogs';
import {
  GENERIC_CONNECT_ERROR,
  useNavigatorData,
  useNavigatorStatusSync,
  type LoadOptions,
  type NavigatorData,
} from './useNavigatorData';
import { emptyCache } from './navigatorTreeReducer';
import { useLatest } from '../../commands/useLatest';
import { enterRow, isPlainTab } from '../../hooks/enterRow';
import { keepFocusOnRemoval } from '../../hooks/keepFocusOnRemoval';
import { listScrollerProps } from '../../hooks/listScrollerProps';
import { ownGet } from '../../utils/ownProperty';
import { onCollectionChanged } from '../../state/collectionChanges';
import { isContextMenuKey, anchorForRow } from '../../utils/contextMenuKey';

export interface NavigatorOpenInput {
  connectionId: string;
  dbName: string;
  collection: string;
}

const ROW_HEIGHT = 28;

const collectionKey = (connectionId: string, dbName: string, collection: string) =>
  JSON.stringify([connectionId, dbName, collection]);

/** `2 databases`, `1 collection`: what the bare digit beside a row counts. */
const countText = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;

/** Past the 10 ms Mantine waits before it returns focus to a closed dialog's opener. */
const TREE_FOCUS_DELAY_MS = 60;
const POINTER_CLICK_GRACE_MS = 500;

/** A row to reveal: a collection, a database on its own, or a Connection's root (no `dbName`). */
export interface NavigatorRevealInput {
  connectionId: string;
  dbName?: string;
  collection?: string;
}

export interface DbCollectionNavigatorProps {
  /** Every saved Connection; the ones in use get a root (`navigatorRoots`). */
  connections: ConnectionSummary[];
  /**
   * Connections with a tab of any kind: a closed one keeps its root while it
   * has one. Absent until the tabs have loaded.
   */
  connectionsWithTabs?: ReadonlySet<string>;
  /** The control under "No connection open.", which opens the Switcher's list. */
  emptyAction?: React.ReactNode;
  /** The Focused Tab's Connection — the root that opens by default. `null` when no tab is open. */
  focusedConnectionId: string | null;
  activeDbName: string | null;
  activeCollection: string | null;
  width?: number;
  onOpenCollection: (
    input: NavigatorOpenInput,
    /** `preview`: a single click, which opens the preview tab (W01 §14.9). */
    opts: { reuseExisting: boolean; preview?: boolean },
  ) => void;
  onOpenAggregation: (input: NavigatorOpenInput) => void;
  /** `returnFocusTo`: the row to refocus, since the menu item that opened the form unmounts first. */
  onEditConnection?: (
    connectionId: string,
    returnFocusTo?: HTMLElement | null,
    opts?: { focus?: 'password' },
  ) => void;
  /** Real Disconnect (not "Cancel connecting"); caller owns confirming and closing tabs. */
  onDisconnect?: (connectionId: string, returnFocusTo?: HTMLElement | null) => void;
  /** Collections with an open tab; the ones that are not the Focused Tab's carry a dot. */
  openCollections?: readonly NavigatorOpenInput[];
  /** Opens a Connection's server overview, from the root's `Server` control and its menu. */
  onOpenServer?: (connectionId: string) => void;
  /** Opens the connection form, from the footer's `+ Add connection`. */
  onAddConnection?: () => void;
  /** Fired after a collection/view drop, so the caller can close any tab still pointing at it. */
  onCollectionDropped?: (connectionId: string, dbName: string, collection: string) => void;
  /** Fired after a database drop; every open tab on it should close. */
  onDatabaseDropped?: (connectionId: string, dbName: string) => void;
  /** Fired after a rename, so the caller can re-point an open tab at the new name. */
  onCollectionRenamed?: (
    connectionId: string,
    dbName: string,
    oldName: string,
    newName: string,
  ) => void;
  /**
   * Opens the reference-rules drawer for the Focused Tab's collection. Scoped
   * to the active row: the drawer reads its rules off the currently open
   * collection tab, not off whichever row the menu was opened from, so the
   * "References…" item is disabled on any other row.
   */
  onOpenReferences?: () => void;
  /** Tree state and loaders owned by the Workspace, so they outlive a collapsed sidebar. */
  data?: NavigatorData;
  /**
   * "Reveal in sidebar": move the tree's focus to this collection's row, or to
   * the database's row when no collection is named, as soon as it is rendered.
   * A new object per request, so revealing the same row twice still fires.
   */
  revealRequest?: NavigatorRevealInput | null;
  /**
   * Called once the reveal has landed, or been dropped because its database
   * settled without the row, so it never fires later.
   */
  onRevealHandled?: () => void;
  /**
   * Opens one of the collection dialogs the context menu opens, from outside
   * the tree (the palette's Rename…, Import…, Drop collection…, Create
   * collection… and Drop database…). A new
   * object per request; `onDialogRequestHandled` is called once it is open.
   */
  dialogRequest?: NavigatorDialogRequest | null;
  onDialogRequestHandled?: () => void;
}

export type NavigatorDialogRequest =
  | (NavigatorOpenInput & { dialog: 'rename' | 'import' | 'drop' })
  /** The database menu's Create collection and Drop database. */
  | { connectionId: string; dbName: string; dialog: 'createCollection' | 'dropDatabase' };

type TreeRow =
  | {
      kind: 'connection';
      id: string;
      conn: ConnectionSummary;
      isPinned: boolean;
      isExpanded: boolean;
      isConnected: boolean;
      dbCount: number | null;
      // #66 — DOM id of this root's own `conn-error` row (`connerr:`/`dberr:`),
      // when one is present, so the row can `aria-describedby` it. A
      // connection can only ever have one of the two at a time (the first
      // needs `status === 'error'`, the second needs a connected, expanded
      // root with a failed db list).
      errorRowId: string | null;
    }
  | {
      kind: 'db';
      id: string;
      connectionId: string;
      db: DbInfo;
      isExpanded: boolean;
      count: number | null;
      refreshing: boolean;
    }
  | {
      kind: 'coll';
      id: string;
      connectionId: string;
      dbName: string;
      coll: CollectionInfo;
      /** The Focused Tab's collection: the one filled row. */
      isActive: boolean;
      /** Open in a tab that is not the Focused Tab: a dot. */
      hasOpenTab: boolean;
    }
  // A 1px rule between the open roots and the not-open ones: inert, never focusable.
  | { kind: 'section-divider'; id: string }
  | { kind: 'skeleton'; id: string; dbName: string }
  | { kind: 'coll-empty'; id: string; dbName: string }
  | { kind: 'db-skeleton'; id: string; index: number }
  | { kind: 'db-empty'; id: string; text: string }
  | { kind: 'filter-empty'; id: string; text: string }
  // Per-root, not a panel above the tree — with several Connections open, a
  // shared error banner can't say which root is down.
  | {
      kind: 'conn-error';
      id: string;
      conn: ConnectionSummary;
      title: string;
      message: string;
      code?: ProbeErrorCode;
      retry: 'connect' | 'databases';
      retryLabel: string;
    };

type MenuItem = ContextMenuItem;

// #58 — `row.id` (`conn:…`/`db:…:…`/`coll:…:…:…`) is already globally unique,
// same reasoning as DocFieldTree's `fieldRowDomId`; just namespaced so it
// can't collide with an unrelated `id` elsewhere on the page.
function navigatorRowDomId(id: string): string {
  return `navigator-row-${id}`;
}

// #66 — the only three kinds a keyboard/AT user can land on. Everything else
// (skeleton/db-skeleton/coll-empty/db-empty/filter-empty/conn-error) is inert content: it
// has no `id`, no focus treatment, and nothing to act on. Used everywhere
// "navigable" is decided, so there's exactly one place that list can drift.
function isNavigableRow(row: TreeRow): boolean {
  return row.kind === 'connection' || row.kind === 'db' || row.kind === 'coll';
}

/**
 * Nearest navigable row at-or-after (`dir` 1) or at-or-before (`dir` -1)
 * `from`. Starting *at* `from` (not past it) makes this recover cleanly even
 * if `focusedId` were ever somehow left pointing at a non-navigable row —
 * the search just walks outward from wherever it is. Returns -1 when there
 * is no navigable row in that direction.
 */
function nearestNavigableIndex(rows: TreeRow[], from: number, dir: 1 | -1): number {
  for (let i = from; i >= 0 && i < rows.length; i += dir) {
    if (isNavigableRow(rows[i])) return i;
  }
  return -1;
}

/**
 * First navigable row after `idx`, without leaving the current node's own
 * subtree — `boundaryKinds` are the row kinds that mark "back out to a
 * sibling or ancestor" (e.g. hitting another `db` or `connection` row).
 * Used by ArrowRight's "step into the first child": the immediate next row
 * can be a skeleton/empty placeholder today, so a blind `rows[idx + 1]`
 * either lands on one or skips past the whole subtree.
 */
function firstNavigableInSubtree(
  rows: TreeRow[],
  idx: number,
  boundaryKinds: ReadonlyArray<TreeRow['kind']>,
): number {
  for (let i = idx + 1; i < rows.length; i += 1) {
    if (boundaryKinds.includes(rows[i].kind)) return -1;
    if (isNavigableRow(rows[i])) return i;
  }
  return -1;
}

const connExpandedKey = (id: string) => `ui.workspace.navigator.connExpanded:${id}`;

/**
 * Scrolls `targetId`'s row into view when it becomes the target, or when it
 * comes back after leaving `rows` (a collapsed database, a filter). Never on
 * a mere `rows` rebuild: background listings — the palette's sweep over every
 * database — rebuild `rows` many times a second, and scrolling on each one
 * pulled the tree back to the selection while someone scrolled away from it.
 */
function useScrollToTarget(
  listRef: React.RefObject<ListImperativeAPI | null>,
  rows: readonly TreeRow[],
  targetId: string | null,
) {
  const scrolledToRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    const idx = targetId ? rows.findIndex((r) => r.id === targetId) : -1;
    if (idx < 0) {
      scrolledToRef.current = null;
      return;
    }
    if (scrolledToRef.current === targetId) return;
    scrolledToRef.current = targetId;
    listRef.current?.scrollToRow({ index: idx, align: 'auto' });
  }, [listRef, rows, targetId]);
}

const NO_CONNECTIONS: ReadonlySet<string> = new Set();

/** Connection-colour rail down the left edge; muted when no live client. */
const SPINE_WIDTH = 3;


export function DbCollectionNavigator({
  connections,
  connectionsWithTabs,
  emptyAction,
  focusedConnectionId,
  activeDbName,
  activeCollection,
  width,
  onOpenCollection,
  onOpenAggregation,
  onEditConnection,
  onDisconnect,
  openCollections,
  onOpenServer,
  onAddConnection,
  onCollectionDropped,
  onDatabaseDropped,
  onCollectionRenamed,
  onOpenReferences,
  data,
  revealRequest,
  onRevealHandled,
  dialogRequest,
  onDialogRequestHandled,
}: DbCollectionNavigatorProps) {
  const T = themeVars;
  // Shared with Workspace (and so the palette) when `data` is passed; the
  // standalone copy is what a navigator mounted on its own reads.
  const own = useNavigatorData();
  const { tree, dispatch, loadDbs, loadColls } = data ?? own;
  const { caches, connectErrors, expandedConnId, expanded } = tree;
  const [filter, setFilter] = React.useState('');
  const [focusedId, setFocusedId] = React.useState<string | null>(null);
  const [pointerRows, setPointerRows] = React.useState<TreeRow[] | null>(null);
  const pointerReleaseTimerRef = React.useRef<number | null>(null);

  React.useEffect(() => () => {
    if (pointerReleaseTimerRef.current !== null) {
      window.clearTimeout(pointerReleaseTimerRef.current);
    }
  }, []);

  React.useEffect(() => {
    if (!pointerRows) return;
    const releaseAfterClick = () => {
      if (pointerReleaseTimerRef.current !== null) {
        window.clearTimeout(pointerReleaseTimerRef.current);
      }
      pointerReleaseTimerRef.current = window.setTimeout(() => {
        pointerReleaseTimerRef.current = null;
        setPointerRows(null);
      }, POINTER_CLICK_GRACE_MS);
    };
    const releaseImmediately = () => {
      if (pointerReleaseTimerRef.current !== null) {
        window.clearTimeout(pointerReleaseTimerRef.current);
        pointerReleaseTimerRef.current = null;
      }
      setPointerRows(null);
    };
    window.addEventListener('pointerup', releaseAfterClick);
    window.addEventListener('pointercancel', releaseImmediately);
    window.addEventListener('blur', releaseImmediately);
    return () => {
      window.removeEventListener('pointerup', releaseAfterClick);
      window.removeEventListener('pointercancel', releaseImmediately);
      window.removeEventListener('blur', releaseImmediately);
    };
  }, [pointerRows]);
  // The focus ring is drawn only while the tree holds the keyboard: a ring
  // left on a row after focus moved to a tab read as a third selection style.
  const [treeFocused, setTreeFocused] = React.useState(false);
  const openKeys = React.useMemo(
    () => new Set((openCollections ?? []).map((c) => collectionKey(c.connectionId, c.dbName, c.collection))),
    [openCollections],
  );
  // Sticky-header trick: overflow:hidden on the container, overflow:auto only on the tree region.
  const treeRef = React.useRef<HTMLDivElement | null>(null);
  const expandedRef = React.useRef(expanded);
  const activeDbNameRef = React.useRef(activeDbName);

  const expandedConn =
    connections.find((c) => c.id === expandedConnId) ?? null;
  const connectionId = expandedConn ? expandedConnId : null;
  // Inlined own-property check (not `ownGet`) so the React Compiler can still
  // prove this memoization-dependency value stable.
  const cache =
    connectionId && Object.prototype.hasOwnProperty.call(caches, connectionId)
      ? caches[connectionId]
      : emptyCache();
  // Gate is the pool's live-client flag, never `cache` (which outlives a drop within a session).
  const isConnected = expandedConn?.status === 'connected';
  // Only the expanded, connected Connection is listed: the tree shows one Connection's databases at a time, and Notes of a disconnected one are not worth a list per row.
  const { notes: connectionNotes } = useConnectionNotes(isConnected ? connectionId : null);
  const [noteTarget, setNoteTarget] = React.useState<{ connectionId: string; dbName: string; collection?: string } | null>(null);
  const dbExpanded = React.useMemo(
    () => (connectionId ? ownGet(expanded, connectionId) ?? {} : {}),
    [expanded, connectionId],
  );

  // The expanded root follows the Focused Tab's Connection on *change*, not
  // value — a root expanded by hand while on another tab stays expanded. Only
  // on the first change (mount) is the stored per-Connection expand flag consulted.
  const followedConnRef = React.useRef<string | null>(null);
  const firstFollowRef = React.useRef(true);
  React.useEffect(() => {
    if (!focusedConnectionId || focusedConnectionId === followedConnRef.current) return;
    followedConnRef.current = focusedConnectionId;
    const isFirst = firstFollowRef.current;
    firstFollowRef.current = false;
    let cancelled = false;
    queueMicrotask(() => {
      void (async () => {
        if (!isFirst) {
          if (cancelled) return;
          dispatch({ type: 'expandedConnSet', id: focusedConnectionId });
          return;
        }
        let stored: boolean | null;
        try {
          stored = await api.prefs.get<boolean>(connExpandedKey(focusedConnectionId));
        } catch {
          stored = null;
        }
        if (cancelled || stored === false) return;
        // Never stomp a root the user opened while this read was in flight.
        dispatch({ type: 'expandedConnSetIfNull', id: focusedConnectionId });
      })();
    });
    return () => {
      cancelled = true;
    };
  }, [focusedConnectionId, dispatch]);

  React.useEffect(() => {
    expandedRef.current = expanded;
  }, [expanded]);

  React.useEffect(() => {
    activeDbNameRef.current = activeDbName;
  }, [activeDbName]);

  // The status subscription goes with whoever owns the tree: the Workspace
  // when `data` is passed (so a reconnect while collapsed still lands), this
  // navigator when it runs standalone.
  useNavigatorStatusSync(data ? null : own);

  // Backfills the error message for a Connection already 'error' at mount,
  // whose failure predates this component's status subscription.
  const backfilledRef = React.useRef<Set<string>>(new Set());
  React.useEffect(() => {
    for (const c of connections) {
      if (c.status !== 'error') {
        backfilledRef.current.delete(c.id);
        continue;
      }
      if (backfilledRef.current.has(c.id)) continue;
      backfilledRef.current.add(c.id);
      const id = c.id;
      void (async () => {
        // No status just means no error banner to backfill; the log keeps the cause.
        const runtime = await api.mongo.status(id).catch((err) => {
          logFailure('reading connection status', err);
          return null;
        });
        if (!runtime || runtime.status !== 'error' || !runtime.errorMessage) return;
        const message = runtime.errorMessage;
        dispatch({ type: 'connectErrorBackfill', id, message, code: runtime.errorCode });
      })();
    }
  }, [connections, dispatch]);

  const dbsPresent = cache.dbs !== null;
  const dbsLoading = cache.dbsLoading;
  const cacheHasError = cache.err !== null;
  React.useEffect(() => {
    if (!connectionId || !isConnected) return;
    if (dbsPresent || dbsLoading || cacheHasError) return;
    queueMicrotask(() => {
      void loadDbs(connectionId);
    });
  }, [connectionId, isConnected, dbsPresent, dbsLoading, cacheHasError, loadDbs]);

  // Auto-expands the Focused Tab's DB + fetches its collections, scoped to
  // that Connection only (another root's same-named DB is a different one).
  const activeIsExpandedRoot =
    !!focusedConnectionId && focusedConnectionId === connectionId;
  const activeDbCollsPresent =
    !!activeDbName && !!ownGet(cache.colls, activeDbName);
  const activeDbCollsLoading =
    !!activeDbName && !!ownGet(cache.collsLoading, activeDbName);
  // The collections fetch does not wait for the database list: both go out
  // together. A DB the list turns out not to have fails into `collsLoadError`.
  // A whole-connection refresh is the exception: it empties the cache and
  // re-fetches the list first, and its own loop decides which DBs reload, so
  // this waits for the list (`dbsPresent` is a dependency) rather than race it.
  const refreshInFlightRef = React.useRef<Set<string>>(new Set());
  // A connection that is not connected is never connected by this fetch (the
  // pool would otherwise open it), and a failed fetch is tried once: a failure
  // leaves the collections absent, which would re-run this effect forever.
  const earlyAttemptedRef = React.useRef<Set<string>>(new Set());
  React.useEffect(() => {
    if (!connectionId || !activeIsExpandedRoot || !activeDbName || !isConnected) return;
    const attemptKey = `${connectionId}\u0000${activeDbName}`;
    if (activeDbCollsPresent) {
      earlyAttemptedRef.current.delete(attemptKey);
      return;
    }
    if (activeDbCollsLoading || earlyAttemptedRef.current.has(attemptKey)) return;
    if (refreshInFlightRef.current.has(connectionId) && !dbsPresent) return;
    earlyAttemptedRef.current.add(attemptKey);
    queueMicrotask(() => {
      void loadColls(connectionId, activeDbName);
    });
  }, [
    isConnected,
    connectionId,
    activeIsExpandedRoot,
    activeDbName,
    activeDbCollsPresent,
    activeDbCollsLoading,
    dbsPresent,
    loadColls,
  ]);

  // Expanded state is set only once the list shows the DB, so a DB that was
  // dropped is never left expanded.
  React.useEffect(() => {
    if (!connectionId || !activeIsExpandedRoot || !activeDbName || !dbsPresent) return;
    queueMicrotask(() => {
      dispatch({ type: 'dbExpandedSet', connectionId, dbName: activeDbName, value: true });
    });
  }, [connectionId, activeIsExpandedRoot, activeDbName, dbsPresent, dispatch]);

  const filterLower = filter.trim().toLowerCase();
  const filterActive = filterLower.length > 0;
  const { pinnedIds, loaded: pinsLoaded } = usePinnedConnections(connections);
  const roots = React.useMemo(
    () => navigatorRoots(connections, connectionsWithTabs ?? NO_CONNECTIONS, pinnedIds),
    [connections, connectionsWithTabs, pinnedIds],
  );
  // Read off the roots, not the rows: a filter hides closed roots without
  // making "nothing is here" true. Tabs and pins may each still add a root, so
  // it waits for both rather than flash at launch.
  const noRoots =
    connections.length > 0 &&
    connectionsWithTabs !== undefined &&
    pinsLoaded &&
    roots.open.length === 0 &&
    roots.closed.length === 0;

  React.useEffect(() => {
    if (!filterActive || !connectionId || !cache.dbs) return;
    queueMicrotask(() => {
      if (!connectionId || !cache.dbs) return;
      for (const db of cache.dbs) {
        if (!ownGet(cache.colls, db.name) && !ownGet(cache.collsLoading, db.name)) {
          void loadColls(connectionId, db.name, { stats: false });
        }
      }
    });
  }, [filterActive, connectionId, cache.dbs, cache.colls, cache.collsLoading, loadColls]);

  const toggleDb = React.useCallback(
    (db: string) => {
      if (!connectionId) return;
      const next = !ownGet(dbExpanded, db);
      dispatch({ type: 'dbExpandedSet', connectionId, dbName: db, value: next });
      // No `collsLoading` guard: a names-only listing (the filter's sweep) may be what is in flight, and opening the
      // database must still ask for its counts. `loadColls` joins an in-flight listing of the same kind itself.
      if (next && (isConnected || !ownGet(cache.colls, db))) {
        void loadColls(connectionId, db);
      }
    },
    [connectionId, dbExpanded, cache.colls, loadColls, isConnected, dispatch],
  );

  // Expanding one root collapses whichever was open (both persisted); expanding
  // a Dormant root also connects it, fire-and-forget like `reconnect` below.
  const toggleConnection = React.useCallback(
    (id: string) => {
      const next = expandedConnId === id ? null : id;
      if (expandedConnId && expandedConnId !== next) {
        const key = connExpandedKey(expandedConnId);
        void api.prefs.set(key, false).catch((err) => logFailure(`saving preference ${key}`, err));
      }
      const expandedKey = connExpandedKey(id);
      void api.prefs.set(expandedKey, next === id).catch((err) => logFailure(`saving preference ${expandedKey}`, err));
      if (next === id && isKnownNotConnected(connections.find((c) => c.id === id))) {
        void api.mongo.connect(id).catch((err) => logFailure('connect', err));
        // The same "last used" stamp the Connection picker records on open.
        markConnectionUsed(id);
      }
      dispatch({ type: 'expandedConnSet', id: next });
    },
    [expandedConnId, connections, dispatch],
  );

  const refreshDb = React.useCallback(
    (id: string, dbName: string, opts: LoadOptions = {}) => {
      // A refresh after a change (`force`) must see that change, so it never
      // joins a listing already in flight. A manual one dedups a rapid
      // double-click: loadColls's own gate doesn't prevent the listCollections
      // call itself. `ownGet`, not `?.` — a hostile `id` can resolve to a
      // truthy inherited Object.prototype member.
      const c = ownGet(caches, id);
      if (!opts.force && c && ownGet(c.collsLoading, dbName)) return;
      void loadColls(id, dbName, opts);
    },
    [caches, loadColls],
  );

  // A write made outside the tree (Save as view in a pipeline tab) lists
  // itself here.
  React.useEffect(
    () => onCollectionChanged((c) => refreshDb(c.connectionId, c.dbName)),
    [refreshDb],
  );

  // Re-populates every previously-expanded DB (except the active one, already
  // re-fetched elsewhere) after a whole-connection refresh. Its loads are
  // forced: an emptied cache means the old in-flight answers are not wanted.
  // A manual refresh is skipped while one runs (keyed by connectionId, so one
  // Connection can't block another); a refresh after a change (`force`) never is.
  const refreshAll = React.useCallback(
    async (id: string, opts: LoadOptions = {}) => {
      if (!opts.force && refreshInFlightRef.current.has(id)) return;
      refreshInFlightRef.current.add(id);
      try {
        const previouslyExpanded = ownGet(expandedRef.current, id) ?? {};
        dispatch({ type: 'cacheReset', id });
        // An explicit refresh is a fresh chance for a database whose early
        // collections fetch failed; the loop below skips the active database.
        for (const key of earlyAttemptedRef.current) {
          if (key.startsWith(`${id}\u0000`)) earlyAttemptedRef.current.delete(key);
        }
        const dbs = await loadDbs(id, { force: true });
        const pending: Promise<void>[] = [];
        for (const db of dbs ?? []) {
          if (ownGet(previouslyExpanded, db.name) && db.name !== activeDbNameRef.current) {
            pending.push(loadColls(id, db.name, { force: true }));
          }
        }
        await Promise.allSettled(pending);
      } finally {
        refreshInFlightRef.current.delete(id);
      }
    },
    [dispatch, loadDbs, loadColls],
  );

  const {
    menu,
    createCollDb,
    renameTarget,
    modifyViewTarget,
    duplicateViewTarget,
    dropCollTarget,
    dropDbTarget,
    importTarget,
    menuTrigger,
    setMenu,
    setCreateCollDb,
    setRenameTarget,
    setModifyViewTarget,
    setDropCollTarget,
    setDropDbTarget,
    setImportTarget,
    setMenuTrigger,
    closeMenu,
    cancelCreateColl,
    handleCollectionCreated,
    cancelRename,
    handleCollectionRenamed,
    cancelModifyView,
    handleViewModified,
    openDuplicateView,
    cancelDuplicateView,
    handleViewDuplicated,
    cancelDropColl,
    handleCollectionDropped,
    cancelDropDb,
    handleDatabaseDropped,
    closeImport,
    handleImported,
  } = useNavigatorDialogs({
    refreshDb,
    refreshAll,
    onCollectionRenamed,
    onCollectionDropped,
    onDatabaseDropped,
  });

  // The same setters the collection menu's items call, so the dialog is the one
  // the menu opens. No menu trigger: focus goes back to wherever it was.
  React.useEffect(() => {
    if (!dialogRequest) return;
    const request = dialogRequest;
    queueMicrotask(() => {
      setMenuTrigger(null);
      const db = { connectionId: request.connectionId, dbName: request.dbName };
      if ('collection' in request) {
        const target = { ...db, collection: request.collection };
        if (request.dialog === 'rename') setRenameTarget(target);
        else if (request.dialog === 'import') setImportTarget(target);
        else setDropCollTarget(target);
      } else if (request.dialog === 'createCollection') setCreateCollDb(db);
      else setDropDbTarget(db);
      onDialogRequestHandled?.();
    });
  }, [dialogRequest, onDialogRequestHandled, setMenuTrigger, setRenameTarget, setImportTarget, setDropCollTarget, setCreateCollDb, setDropDbTarget]);

  const disconnect = React.useCallback((id: string) => {
    void disconnectConnection(id);
  }, []);

  const reconnect = React.useCallback((id: string) => {
    void api.mongo.connect(id).catch((err) => logFailure('reconnect', err));
    markConnectionUsed(id);
  }, []);

  const retryDatabases = React.useCallback((cid: string) => void loadDbs(cid), [loadDbs]);

  const onCreateCollection = React.useCallback((cid: string, db: string) => {
    setMenuTrigger(null);
    setCreateCollDb({ connectionId: cid, dbName: db });
  }, [setMenuTrigger, setCreateCollDb]);

  // Flat row list, used for both rendering and keyboard navigation.
  const rows = React.useMemo<TreeRow[]>(() => {
    const matches = (name: string) =>
      !filterActive || name.toLowerCase().includes(filterLower);
    const out: TreeRow[] = [];
    // A filter hides the closed roots: it searches collections, and a closed
    // root has none to show.
    const openConns = roots.open;
    const closedConns = filterActive ? [] : roots.closed;
    for (const conn of [...openConns, ...closedConns]) {
      if (openConns.length > 0 && closedConns.length > 0 && conn.id === closedConns[0].id) {
        out.push({ kind: 'section-divider', id: 'section-divider' });
      }
      const isExpanded = conn.id === connectionId;
      // #66 — computed up front so the row below can carry it: `cache` is
      // only ever this connection's own cache when `isExpanded` (it's a
      // single value keyed by the one open root), so `dberr` can only apply
      // here, never to a collapsed sibling.
      const errorRowId =
        conn.status === 'error'
          ? navigatorRowDomId(`connerr:${conn.id}`)
          : isExpanded && isConnected && cache.err
            ? navigatorRowDomId(`dberr:${conn.id}`)
            : null;
      out.push({
        kind: 'connection',
        id: `conn:${conn.id}`,
        conn,
        isPinned: pinnedIds.has(conn.id),
        isExpanded,
        isConnected: conn.status === 'connected',
        dbCount: isExpanded && isConnected && cache.dbs ? cache.dbs.length : null,
        errorRowId,
      });
      // A failed connect explains itself on its own root, expanded or not.
      if (conn.status === 'error') {
        out.push({
          kind: 'conn-error',
          id: `connerr:${conn.id}`,
          conn,
          title: 'Could not connect',
          message: ownGet(connectErrors, conn.id)?.message ?? GENERIC_CONNECT_ERROR,
          code: ownGet(connectErrors, conn.id)?.code,
          retry: 'connect',
          retryLabel: `Retry connecting to ${conn.name}`,
        });
        continue;
      }
      if (!isExpanded) continue;
      if (!isConnected) {
        out.push({
          kind: 'db-empty',
          id: `no-client:${conn.id}`,
          text: conn.status === 'connecting' ? 'Connecting…' : 'Not connected. Nothing to browse.',
        });
        continue;
      }
      if (cache.err) {
        out.push({
          kind: 'conn-error',
          id: `dberr:${conn.id}`,
          conn,
          title: "Couldn't load databases",
          message: cache.err.message,
          retry: 'databases',
          retryLabel: `Retry loading databases for ${conn.name}`,
        });
        continue;
      }
      if (cache.dbs === null) {
        for (let i = 0; i < 3; i += 1) {
          out.push({ kind: 'db-skeleton', id: `dbskel:${conn.id}:${i}`, index: i });
        }
        continue;
      }
      if (cache.dbs.length === 0) {
        out.push({ kind: 'db-empty', id: `nodbs:${conn.id}`, text: 'No databases.' });
        continue;
      }
      for (const db of cache.dbs) {
        const dbIsExpanded = filterActive ? true : !!ownGet(dbExpanded, db.name);
        const colls = ownGet(cache.colls, db.name);
        const filteredColls = colls ? colls.filter((c) => matches(c.name)) : null;
        if (filterActive && filteredColls && filteredColls.length === 0) continue;
        out.push({
          kind: 'db',
          id: `db:${conn.id}:${db.name}`,
          connectionId: conn.id,
          db,
          isExpanded: dbIsExpanded,
          count: colls ? colls.length : null,
          refreshing: !!colls && !!ownGet(cache.collsLoading, db.name),
        });
        if (!dbIsExpanded) continue;
        if (!colls && ownGet(cache.collsLoading, db.name)) {
          for (let i = 0; i < 3; i += 1) {
            out.push({ kind: 'skeleton', id: `skel:${conn.id}:${db.name}:${i}`, dbName: db.name });
          }
          continue;
        }
        if (colls && (!filteredColls || filteredColls.length === 0)) {
          out.push({ kind: 'coll-empty', id: `empty:${conn.id}:${db.name}`, dbName: db.name });
          continue;
        }
        for (const c of filteredColls ?? []) {
          out.push({
            kind: 'coll',
            id: `coll:${conn.id}:${db.name}:${c.name}`,
            connectionId: conn.id,
            dbName: db.name,
            coll: c,
            isActive:
              conn.id === focusedConnectionId &&
              db.name === activeDbName &&
              c.name === activeCollection,
            hasOpenTab: openKeys.has(collectionKey(conn.id, db.name, c.name)),
          });
        }
      }
      // Said only once every list is in: a database still loading may yet match.
      const lists = cache.dbs.map((db) => ownGet(cache.colls, db.name));
      if (filterActive && lists.every((colls) => colls?.every((c) => !matches(c.name)))) {
        out.push({ kind: 'filter-empty', id: `nomatch:${conn.id}`, text: `No collections match “${filterLower}”.` });
      }
    }
    return out;
  }, [
    roots,
    pinnedIds,
    connectErrors,
    connectionId,
    isConnected,
    focusedConnectionId,
    cache.err,
    cache.dbs,
    cache.colls,
    cache.collsLoading,
    dbExpanded,
    filterActive,
    filterLower,
    activeDbName,
    activeCollection,
    openKeys,
  ]);

  // The last root can go while the tree has the keyboard (a Disconnect from its
  // menu). An empty tree has nothing to walk, so the button that stands in for
  // it takes the focus instead.
  const emptyRef = React.useRef<HTMLDivElement | null>(null);
  const focusEmptyAction = React.useCallback(() => emptyRef.current?.querySelector('button')?.focus(), []);
  React.useEffect(() => {
    if (noRoots && document.activeElement === treeRef.current) focusEmptyAction();
  }, [noRoots, focusEmptyAction]);

  const listRef = useListRef(null);

  // Keep the rendered row order stable until a pointer-initiated click has
  // been dispatched; a background refresh can otherwise move the row under it.
  const displayedRows = pointerRows ?? rows;
  const handleTreePointerDown = React.useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (!(e.target instanceof Element) || !e.target.closest('[role="treeitem"][data-testid^="nav-coll-"]')) return;
    if (pointerReleaseTimerRef.current !== null) {
      window.clearTimeout(pointerReleaseTimerRef.current);
      pointerReleaseTimerRef.current = null;
    }
    setPointerRows((prev) => prev ?? [...rows]);
  }, [rows]);
  const releasePointerRows = React.useCallback(() => {
    if (pointerReleaseTimerRef.current !== null) {
      window.clearTimeout(pointerReleaseTimerRef.current);
      pointerReleaseTimerRef.current = null;
    }
    setPointerRows(null);
  }, []);
  const handleTreeClick = React.useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (e.detail >= 2) releasePointerRows();
  }, [releasePointerRows]);

  // The requested row may not exist yet (its database still loading, or the
  // navigator only just mounted), so the request waits for the displayed rows that contain
  // it. Focusing it lets the focusedId effect below scroll it into view.
  // A name filter that hides the row would hold it back forever, so a reveal
  // clears it. It also re-lists the database's collections (sharing a load
  // already in flight): once that settles without the collection — dropped, or
  // the listing failed — the request is spent, so it never fires later.
  const pendingRevealRef = React.useRef<{ req: NavigatorRevealInput; listed: boolean } | null>(null);
  // A Connection's root is revealed to be used with the keyboard, so the tree
  // takes focus. The palette that asked for it is still closing: Mantine's
  // focus return runs 10 ms after, and answers to whatever holds focus then.
  // Waiting it out leaves the tree the last to ask, whichever came first.
  const focusTimerRef = React.useRef<number | null>(null);
  const focusTreeSoon = React.useCallback(() => {
    if (focusTimerRef.current !== null) window.clearTimeout(focusTimerRef.current);
    focusTimerRef.current = window.setTimeout(() => {
      focusTimerRef.current = null;
      // A dialog that opened meanwhile keeps the keyboard.
      if (document.activeElement?.closest('[role="dialog"], [role="alertdialog"]')) return;
      treeRef.current?.focus();
    }, TREE_FOCUS_DELAY_MS);
  }, []);
  React.useEffect(
    () => () => {
      if (focusTimerRef.current !== null) window.clearTimeout(focusTimerRef.current);
    },
    [],
  );
  const [revealListed, setRevealListed] = React.useState(0);
  React.useEffect(() => {
    if (!revealRequest) return;
    const { dbName } = revealRequest;
    // A root needs no listing: it is drawn once the Connection is.
    const pending = { req: revealRequest, listed: dbName === undefined };
    pendingRevealRef.current = pending;
    queueMicrotask(() => setFilter(''));
    if (dbName === undefined) return;
    void loadColls(revealRequest.connectionId, dbName).then(() => {
      pending.listed = true;
      setRevealListed((n) => n + 1);
    });
  }, [revealRequest, loadColls]);
  React.useEffect(() => {
    const pending = pendingRevealRef.current;
    if (!pending) return;
    const { req } = pending;
    const { dbName } = req;
    const id =
      dbName === undefined
        ? `conn:${req.connectionId}`
        : req.collection === undefined
        ? `db:${req.connectionId}:${dbName}`
        : `coll:${req.connectionId}:${dbName}:${req.collection}`;
    const idx = displayedRows.findIndex((r) => r.id === id);
    if (idx >= 0) {
      pendingRevealRef.current = null;
      // Scrolled here, not left to the focus change: revealing the row that
      // already has focus changes nothing that would scroll it.
      listRef.current?.scrollToRow({ index: idx, align: 'auto' });
      queueMicrotask(() => {
        setFocusedId(id);
        if (dbName === undefined) focusTreeSoon();
        onRevealHandled?.();
      });
      return;
    }
    // A root that is not drawn yet is waited for; it is never "gone" like a listed row.
    if (dbName === undefined) return;
    const c = ownGet(caches, req.connectionId);
    if (!pending.listed || ownGet(c?.collsLoading ?? {}, dbName)) return;
    // A database's own row is drawn from its listing already: absent once its
    // collections are in, it is gone.
    if (req.collection !== undefined && ownGet(c?.colls ?? {}, dbName)?.some((x) => x.name === req.collection)) return;
    pendingRevealRef.current = null;
    queueMicrotask(() => onRevealHandled?.());
  }, [displayedRows, revealListed, onRevealHandled, caches, listRef, focusTreeSoon]);
  const rowHeight = useDynamicRowHeight({ defaultRowHeight: ROW_HEIGHT });

  React.useEffect(() => {
    const activeId =
      focusedConnectionId && activeDbName && activeCollection
        ? `coll:${focusedConnectionId}:${activeDbName}:${activeCollection}`
        : null;
    const focusedStillVisible = focusedId
      ? displayedRows.some((r) => r.id === focusedId)
      : false;
    if (focusedId && focusedStillVisible) return;
    if (!focusedId && !activeId) return;
    queueMicrotask(() => {
      setFocusedId((prev) => {
        if (prev && displayedRows.some((r) => r.id === prev)) return prev;
        return activeId ?? displayedRows[0]?.id ?? null;
      });
    });
  }, [displayedRows, focusedId, focusedConnectionId, activeDbName, activeCollection]);

  const activeRowId =
    focusedConnectionId && activeDbName && activeCollection
      ? `coll:${focusedConnectionId}:${activeDbName}:${activeCollection}`
      : null;
  useScrollToTarget(listRef, displayedRows, activeRowId);
  useScrollToTarget(listRef, displayedRows, focusedId);

  const openFromRow = React.useCallback(
    (
      row: Extract<TreeRow, { kind: 'coll' }>,
      opts: { newTab?: boolean; aggregation?: boolean; preview?: boolean },
    ) => {
      const input: NavigatorOpenInput = {
        connectionId: row.connectionId,
        dbName: row.dbName,
        collection: row.coll.name,
      };
      if (opts.aggregation) {
        onOpenAggregation(input);
      } else {
        onOpenCollection(input, { reuseExisting: !opts.newTab, preview: opts.preview });
      }
    },
    [onOpenCollection, onOpenAggregation],
  );

  const handleCollClick = React.useCallback((
    e: React.MouseEvent,
    row: Extract<TreeRow, { kind: 'coll' }>,
  ) => {
    e.preventDefault();
    setFocusedId(row.id);
    if (e.altKey) {
      openFromRow(row, { aggregation: true });
      return;
    }
    const newTab = e.metaKey || e.ctrlKey;
    // A single click previews; the second click of a double-click (detail 2)
    // keeps the tab the first one opened, as does ⌘-click's new tab.
    openFromRow(row, { newTab, preview: !newTab && e.detail < 2 });
  }, [openFromRow]);

  const latestRows = useLatest(displayedRows);
  const onKeyDown = (e: React.KeyboardEvent) => {
    // #66 — a key bubbling up from a nested real control (Retry, Cancel,
    // Create collection, Refresh…) is that control's own action, not the
    // tree's roving-focus navigation. Without this, an ancestor
    // `preventDefault()` on the bubble phase cancels the button's own
    // Enter-activates-click default action before it fires — mirrors
    // `useRovingFocus`'s identical guard and TableView/TreeView's copy of it.
    if (e.target !== e.currentTarget) return;
    if (displayedRows.length === 0) return;
    const idx = focusedId ? displayedRows.findIndex((r) => r.id === focusedId) : -1;
    const row = idx >= 0 ? displayedRows[idx] : null;

    // #55 — Shift+F10 / ContextMenu key: open the menu for the focused row,
    // anchored to its bounding rect, not a stale cursor position. #133 — the
    // list is virtualized, and PageDown or the wheel can have scrolled that
    // row out and unmounted it: open anyway (anchored to the tree) and bring
    // the row back into view.
    if (isContextMenuKey(e)) {
      if (!row) return;
      e.preventDefault();
      const rowEl = document.getElementById(navigatorRowDomId(row.id));
      const anchor = anchorForRow(rowEl, treeRef.current);
      if (!anchor) return;
      if (!rowEl) listRef.current?.scrollToRow({ index: idx, align: 'auto' });
      openMenuFor(row, anchor);
      return;
    }

    // A Connection or Database row shows its buttons while it is the active one.
    // Scrolled out and unmounted, it has none for Tab to reach: bring it back
    // first. A Collection row has no buttons, so Tab leaves the tree as usual.
    if (isPlainTab(e)) {
      if (!row || (row.kind !== 'connection' && row.kind !== 'db')) return;
      const rowElementId = navigatorRowDomId(row.id);
      if (document.getElementById(rowElementId)) return;
      e.preventDefault();
      enterRow(e.currentTarget, rowElementId, () => {
        // Looked up on each call: rows can load or close while the row is on its way.
        const at = latestRows.current.findIndex((r) => r.id === row.id);
        if (at >= 0) listRef.current?.scrollToRow({ index: at, align: 'auto' });
      });
      return;
    }

    switch (e.key) {
      case 'ArrowDown': {
        e.preventDefault();
        // #66 — start the search AT `idx` (not `idx + 1`) whenever the
        // currently focused row isn't itself navigable, so a stray
        // placeholder focus (should never happen — see the audit at this
        // ticket's call sites) still recovers to the nearest navigable row
        // below it, rather than skipping one past it.
        const from = idx < 0 ? 0 : row && isNavigableRow(row) ? idx + 1 : idx;
        const next = nearestNavigableIndex(displayedRows, from, 1);
        if (next >= 0) setFocusedId(displayedRows[next].id);
        return;
      }
      case 'ArrowUp': {
        e.preventDefault();
        const from = idx < 0 ? 0 : row && isNavigableRow(row) ? idx - 1 : idx;
        const next = nearestNavigableIndex(displayedRows, from, -1);
        if (next >= 0) setFocusedId(displayedRows[next].id);
        return;
      }
      case 'ArrowRight': {
        if (!row) return;
        e.preventDefault();
        if (row.kind === 'connection') {
          if (!row.isExpanded) {
            toggleConnection(row.conn.id);
          } else {
            const next = firstNavigableInSubtree(displayedRows, idx, ['connection']);
            if (next >= 0) setFocusedId(displayedRows[next].id);
          }
        } else if (row.kind === 'db') {
          if (!row.isExpanded) {
            toggleDb(row.db.name);
          } else {
            const next = firstNavigableInSubtree(displayedRows, idx, ['db', 'connection']);
            if (next >= 0) setFocusedId(displayedRows[next].id);
          }
        }
        return;
      }
      case 'ArrowLeft': {
        if (!row) return;
        e.preventDefault();
        // #66 — `row` can only ever be `connection`/`db`/`coll` now (the
        // invariant every other case here maintains), so the old
        // `conn-error` branch and its final `else if (connectionId)`
        // catch-all — the fallback for a placeholder having somehow been
        // focused — are unreachable and gone.
        if (row.kind === 'connection' && row.isExpanded) {
          toggleConnection(row.conn.id);
        } else if (row.kind === 'db' && row.isExpanded) {
          toggleDb(row.db.name);
        } else if (row.kind === 'db') {
          setFocusedId(`conn:${row.connectionId}`);
        } else if (row.kind === 'coll') {
          setFocusedId(`db:${row.connectionId}:${row.dbName}`);
        }
        return;
      }
      case 'Home': {
        e.preventDefault();
        const next = nearestNavigableIndex(displayedRows, 0, 1);
        if (next >= 0) setFocusedId(displayedRows[next].id);
        return;
      }
      case 'End': {
        e.preventDefault();
        const next = nearestNavigableIndex(displayedRows, displayedRows.length - 1, -1);
        if (next >= 0) setFocusedId(displayedRows[next].id);
        return;
      }
      case 'Enter': {
        if (!row) return;
        e.preventDefault();
        if (row.kind === 'connection') {
          toggleConnection(row.conn.id);
        } else if (row.kind === 'db') {
          toggleDb(row.db.name);
        } else if (row.kind === 'coll') {
          if (e.altKey) openFromRow(row, { aggregation: true });
          else openFromRow(row, { newTab: e.metaKey || e.ctrlKey });
        }
        return;
      }
      default:
        return;
    }
  };

  // #58/#66 — the container (not a row) always holds real DOM focus; the
  // active row is only named via `aria-activedescendant`, and only when it's
  // `isNavigableRow` — `focusedId` can no longer land on a placeholder (see
  // the onKeyDown audit above), but this stays defensive rather than assuming.
  const focusedRow = focusedId ? displayedRows.find((r) => r.id === focusedId) : undefined;
  const activeDescendantId =
    focusedRow && isNavigableRow(focusedRow) ? navigatorRowDomId(focusedRow.id) : undefined;

  const buildCollMenu = React.useCallback((
    row: Extract<TreeRow, { kind: 'coll' }>,
  ): MenuItem[] => [
    { kind: 'item', label: 'Open', icon: I.open, onClick: () => openFromRow(row, {}) },
    { kind: 'item', label: 'Open in new tab', icon: I.openTab, onClick: () => openFromRow(row, { newTab: true }) },
    { kind: 'item', label: 'Open as aggregation', icon: I.play, onClick: () => openFromRow(row, { aggregation: true }) },
    { kind: 'sep' },
    { kind: 'item', label: 'Copy name', icon: I.copy, onClick: () => void copyToClipboard(row.coll.name, 'Collection name copied to the clipboard.') },
    { kind: 'item', label: 'Copy namespace', icon: I.copy, onClick: () => void copyToClipboard(`${row.dbName}.${row.coll.name}`, 'Namespace copied to the clipboard.') },
    {
      kind: 'item',
      label: 'Edit note…',
      icon: I.edit,
      onClick: () => setNoteTarget({ connectionId: row.connectionId, dbName: row.dbName, collection: row.coll.name }),
    },
    { kind: 'sep' },
    {
      kind: 'item',
      label: 'References…',
      icon: I.link,
      onClick: () => onOpenReferences?.(),
      disabled: !row.isActive || !onOpenReferences,
      disabledTitle: 'Open this collection first',
    },
    { kind: 'sep' },
    // A view holds no documents of its own to import into.
    ...(row.coll.type === 'view'
      ? []
      : [{
          kind: 'item' as const,
          label: 'Import documents…',
          icon: I.upload,
          onClick: () =>
            setImportTarget({
              connectionId: row.connectionId,
              dbName: row.dbName,
              collection: row.coll.name,
            }),
        }]),
    ...(row.coll.type === 'view'
      ? [
          {
            kind: 'item' as const,
            label: 'Modify view',
            icon: I.edit,
            onClick: () =>
              setModifyViewTarget({
                connectionId: row.connectionId,
                dbName: row.dbName,
                collection: row.coll.name,
              }),
          },
          {
            kind: 'item' as const,
            label: 'Duplicate view…',
            icon: I.copy,
            onClick: () => openDuplicateView(row.connectionId, row.dbName, row.coll.name),
          },
        ]
      : [{
          kind: 'item' as const,
          label: 'Rename collection',
          icon: I.edit,
          onClick: () =>
            setRenameTarget({
              connectionId: row.connectionId,
              dbName: row.dbName,
              collection: row.coll.name,
            }),
        }]),
    {
      kind: 'item',
      label: row.coll.type === 'view' ? 'Drop view' : 'Drop collection',
      icon: I.trash,
      onClick: () =>
        setDropCollTarget({
          connectionId: row.connectionId,
          dbName: row.dbName,
          collection: row.coll.name,
        }),
      destructive: true,
    },
  ], [openFromRow, setRenameTarget, setModifyViewTarget, openDuplicateView, setDropCollTarget, setImportTarget, setNoteTarget, onOpenReferences]);

  const buildDbMenu = React.useCallback((row: Extract<TreeRow, { kind: 'db' }>): MenuItem[] => [
    {
      kind: 'item',
      label: 'Create collection',
      icon: I.plus,
      onClick: () => setCreateCollDb({ connectionId: row.connectionId, dbName: row.db.name }),
    },
    {
      kind: 'item',
      label: 'Refresh collections',
      icon: I.sync,
      onClick: () => refreshDb(row.connectionId, row.db.name),
    },
    { kind: 'item', label: 'Copy DB name', icon: I.copy, onClick: () => void copyToClipboard(row.db.name, 'Database name copied to the clipboard.') },
    {
      kind: 'item',
      label: 'Edit note…',
      icon: I.edit,
      onClick: () => setNoteTarget({ connectionId: row.connectionId, dbName: row.db.name }),
    },
    { kind: 'sep' },
    {
      kind: 'item',
      label: 'Drop database',
      icon: I.trash,
      onClick: () => setDropDbTarget({ connectionId: row.connectionId, dbName: row.db.name }),
      destructive: true,
    },
  ], [refreshDb, setCreateCollDb, setDropDbTarget, setNoteTarget]);

  const buildConnectionMenu = React.useCallback((
    row: Extract<TreeRow, { kind: 'connection' }>,
    trigger: HTMLElement | null,
  ): MenuItem[] => {
    const id = row.conn.id;
    const items: MenuItem[] = [
      {
        kind: 'item',
        label: 'Server overview',
        icon: I.server,
        onClick: () => onOpenServer?.(id),
        disabled: !onOpenServer,
        disabledTitle: 'Server overview not available',
      },
      {
        kind: 'item',
        label: 'Refresh databases',
        icon: I.sync,
        onClick: () => void refreshAll(id),
        disabled: !row.isExpanded || !row.isConnected,
        disabledTitle: row.isConnected ? 'Expand this connection first' : 'Not connected',
      },
      {
        kind: 'item',
        label: 'Edit connection',
        icon: I.edit,
        onClick: () => onEditConnection?.(id, trigger),
        disabled: !onEditConnection,
        disabledTitle: 'Edit navigation not available',
      },
      {
        kind: 'item',
        label: 'Copy connection string',
        icon: I.copy,
        onClick: () => copyConnectionString(id),
      },
      // Agent Access (X27 §12.3): main asks, checks privileges, and turns Agent Access on with the share when it is off.
      row.conn.shareWithAgents
        ? { kind: 'item', label: AGENT_ACCESS_COPY.stopShareAction, icon: I.plugOff, onClick: () => void stopSharingWithAgents(id) }
        : {
            kind: 'item',
            label: AGENT_ACCESS_COPY.shareAction,
            icon: I.plug,
            onClick: () => void shareWithAgents(id),
            disabled: !row.isConnected,
            disabledTitle: AGENT_ACCESS_COPY.openFirst,
          },
      { kind: 'sep' },
    ];
    if (row.isConnected) {
      items.push({
        kind: 'item',
        label: 'Disconnect',
        icon: I.close,
        // Routed through the caller's confirm flow, unlike "Cancel connecting" below.
        onClick: () => onDisconnect?.(id, trigger),
        destructive: true,
        disabled: !onDisconnect,
        disabledTitle: 'Disconnect not available',
      });
    } else if (row.conn.status === 'connecting') {
      items.push({
        kind: 'item',
        label: 'Cancel connecting',
        icon: I.close,
        onClick: () => disconnect(id),
      });
    } else {
      items.push({
        kind: 'item',
        label: 'Reconnect',
        icon: I.sync,
        onClick: () => reconnect(id),
      });
    }
    return items;
  }, [refreshAll, onEditConnection, onOpenServer, onDisconnect, disconnect, reconnect]);

  // #55/#69 — shared by the mouse (`onRowContextMenu`) and keyboard
  // (Shift+F10 / ContextMenu key, in `onKeyDown` above) open paths; only the
  // anchor coordinate differs between them now — both hand `ContextMenu` the
  // same `returnFocusTo` (see below).
  const openMenuFor = React.useCallback(
    (row: TreeRow, anchor: { x: number; y: number }) => {
      setFocusedId(row.id);
      // #58 — used to be `e.currentTarget` (the row itself). Rows no longer
      // carry a `tabIndex` (see ConnectionRow/DbRow/CollRow below), so a row
      // is not a valid `.focus()` target any more — `useDialogFocusReturn`
      // would silently no-op and drop focus to `<body>`. The tree container
      // is the one thing here that always holds real focus and always stays
      // mounted (a row can scroll out of the virtualized window and unmount),
      // so it's what every dialog this menu can open — and `onEditConnection`/
      // `onDisconnect`, which hand `trigger` on to `Workspace.tsx` — return
      // focus to. `focusedId` (set just above) still names the right row, so
      // `aria-activedescendant` keeps pointing at it.
      const trigger = treeRef.current;
      setMenuTrigger(trigger);
      let items: MenuItem[] = [];
      if (row.kind === 'coll') items = buildCollMenu(row);
      else if (row.kind === 'db') items = buildDbMenu(row);
      else if (row.kind === 'connection') items = buildConnectionMenu(row, trigger);
      if (items.length === 0) return;
      setMenu({
        ...anchor,
        items,
        // #69 — set on both open paths now (`trigger` is a valid focus
        // target for either — see the comment above), so Escape/click-away
        // no longer strands focus on `<body>` after a right-click. Mantine's
        // own `FocusTrap` already grabs focus into the menu on any open
        // regardless of this field (see `ContextMenuState.returnFocusTo`'s
        // docstring) — only the close-time restore was missing for a mouse
        // open, and this is that.
        returnFocusTo: trigger,
      });
    },
    [setMenuTrigger, buildCollMenu, buildDbMenu, buildConnectionMenu, setMenu],
  );

  const onRowContextMenu = React.useCallback(
    (e: React.MouseEvent, row: TreeRow) => {
      e.preventDefault();
      e.stopPropagation();
      openMenuFor(row, { x: e.clientX, y: e.clientY });
    },
    [openMenuFor],
  );

  const spineFor = React.useCallback(
    (conn: ConnectionSummary) =>
      conn.status === 'connected' ? conn.color || T.greenDot : T.border,
    [T.greenDot, T.border],
  );
  const subtreeSpine = expandedConn ? spineFor(expandedConn) : T.border;

  const readOnlyOf = React.useCallback(
    (id: string) => connections.find((c) => c.id === id)?.readOnly ?? false,
    [connections],
  );

  // Memoized so <List> gets the same object across renders that don't touch
  // any of these fields — a fresh literal here would re-trigger every visible
  // row (TableView's and TreeView's rowProps are memoized the same way).
  const rowProps = React.useMemo<NavRowProps>(
    () => ({
      rows: displayedRows,
      focusedId: treeFocused ? focusedId : null,
      focusedConnectionId,
      activeDbName,
      isConnected,
      subtreeSpine,
      spineFor,
      T,
      onOpenServer,
      setFocusedId,
      clearFilter: () => setFilter(''),
      toggleConnection,
      toggleDb,
      refreshDb,
      cancelConnection: disconnect,
      retryConnection: reconnect,
      reenterPassword: onEditConnection,
      retryDatabases,
      onCreateCollection,
      handleCollClick,
      onRowContextMenu,
      notes: connectionNotes,
      notesConnectionId: isConnected ? connectionId : null,
    }),
    [
      displayedRows,
      focusedId,
      treeFocused,
      focusedConnectionId,
      activeDbName,
      isConnected,
      subtreeSpine,
      spineFor,
      T,
      onOpenServer,
      toggleConnection,
      toggleDb,
      refreshDb,
      disconnect,
      reconnect,
      onEditConnection,
      retryDatabases,
      onCreateCollection,
      handleCollClick,
      onRowContextMenu,
      connectionNotes,
      connectionId,
    ],
  );

  return (
    <div
      aria-label="Database navigator"
      style={{
        // AppShell.Navbar pins width via its own CSS var; 100% fills it there.
        width: width ?? '100%',
        height: '100%',
        borderRight: `1px solid ${T.border}`,
        background: T.surface,
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
        flexShrink: 0,
      }}
    >
      <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
      {/* Filter + refresh row */}
      <div
        style={{
          // 44px like the Aggregation toolbar beside it, so the two rules line up.
          height: 44,
          boxSizing: 'border-box',
          padding: '0 10px',
          borderBottom: `1px solid ${T.border}`,
          display: 'flex',
          gap: themeVars.gapXs,
          alignItems: 'center',
          flexShrink: 0,
        }}
      >
        <div
          style={{
            flex: 1,
            // Without this the input's intrinsic width pushes Refresh out of the panel.
            minWidth: 0,
            display: 'flex',
            alignItems: 'center',
            gap: themeVars.gapXs,
            padding: '4px 8px',
            background: T.surfaceRaised,
            border: `1px solid ${T.border}`,
            borderRadius: T.rs,
            color: T.textGhost,
          }}
        >
          {I.search}
          <input
            aria-label="Filter collections"
            placeholder="Filter collections"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            // Escape clears what was typed; a second one, on an empty filter, leaves the field.
            onKeyDown={(e) => {
              if (e.key !== 'Escape') return;
              e.stopPropagation();
              if (filter !== '') setFilter('');
              else e.currentTarget.blur();
            }}
            style={{
              flex: 1,
              background: 'transparent',
              border: 'none',
              outline: 'none',
              fontSize: T.fsSm,
              color: T.text,
              minWidth: 0,
            }}
          />
        </div>
        <Tooltip label="Refresh connection" withArrow openDelay={400}>
          <ActionIcon
            variant="default"
            size={24}
            style={{ flexShrink: 0 }}
            c={connectionId && isConnected ? T.textMuted : undefined}
            onClick={() => {
              if (connectionId) void refreshAll(connectionId);
            }}
            aria-label="Refresh"
            disabled={!connectionId || !isConnected}
          >
            {I.sync}
          </ActionIcon>
        </Tooltip>
      </div>

      {/* Tree (connection → DB → collection). The container owns ARIA + keyboard
          nav; <List> owns the scroll viewport. */}
      <div
        ref={treeRef}
        role="tree"
        tabIndex={noRoots ? -1 : 0}
        aria-label="Databases and collections"
        aria-activedescendant={activeDescendantId}
        onKeyDown={onKeyDown}
        onPointerDownCapture={handleTreePointerDown}
        onPointerCancel={releasePointerRows}
        onClick={handleTreeClick}
        onFocus={(e) => {
          keepFocusOnRemoval(e);
          // A dialog opened from the tree hands focus back to it, roots or not.
          if (noRoots && e.target === e.currentTarget) focusEmptyAction();
          else setTreeFocused(true);
        }}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) setTreeFocused(false);
        }}
        style={{
          flex: noRoots ? 'none' : 1,
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          outline: 'none',
        }}
      >
        {/* Both failure surfaces — a failed connect and a failed db list —
            are `conn-error` rows inside the list now, so each sits on
            the root it belongs to rather than above all of them. */}
        {displayedRows.length > 0 && (
          <List<NavRowProps>
            listRef={listRef}
            rowComponent={NavRow as typeof NavRowImpl}
            rowCount={displayedRows.length}
            rowHeight={rowHeight}
            overscanCount={8}
            rowProps={rowProps}
            {...listScrollerProps}
            style={{
              flex: 1,
              minHeight: 0,
              // Rows keep their place when the tree starts or stops fitting.
              scrollbarGutter: 'stable',
            }}
          />
        )}

      </div>

      {/* Beside the tree, not in it: a tree holds only its items. */}
      {noRoots && (
        <div
          ref={emptyRef}
          data-testid="nav-no-roots"
          style={{
            flex: 1,
            minHeight: 0,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: T.gapSm,
            padding: '24px 12px',
            textAlign: 'center',
            fontSize: T.fsSm,
            color: T.textMuted,
          }}
        >
          No connection open.
          {emptyAction}
        </div>
      )}

      {onAddConnection && (
        <div
          style={{
            height: 32,
            flexShrink: 0,
            display: 'flex',
            alignItems: 'center',
            padding: '0 6px',
            borderTop: `1px solid ${T.border}`,
          }}
        >
          <Button type="button" variant="subtle" color="gray" size="compact-xs" fz={T.fsSm} onClick={onAddConnection}>
            + Add connection
          </Button>
        </div>
      )}

      {menu && <ContextMenu menu={menu} onClose={closeMenu} />}

      {createCollDb && (
        <CreateCollectionDrawer
          connectionId={createCollDb.connectionId}
          dbName={createCollDb.dbName}
          returnFocusTo={menuTrigger}
          onCancel={cancelCreateColl}
          onCreated={handleCollectionCreated}
        />
      )}

      {renameTarget && (
        <RenameCollectionModal
          connectionId={renameTarget.connectionId}
          dbName={renameTarget.dbName}
          collection={renameTarget.collection}
          returnFocusTo={menuTrigger}
          onCancel={cancelRename}
          onRenamed={handleCollectionRenamed}
        />
      )}

      {noteTarget && (
        <NoteEditDialog
          connectionId={noteTarget.connectionId}
          dbName={noteTarget.dbName}
          collection={noteTarget.collection}
          returnFocusTo={menuTrigger}
          onClose={() => setNoteTarget(null)}
        />
      )}

      {modifyViewTarget && (
        <ModifyViewModal
          connectionId={modifyViewTarget.connectionId}
          dbName={modifyViewTarget.dbName}
          collection={modifyViewTarget.collection}
          returnFocusTo={menuTrigger}
          onClose={cancelModifyView}
          onSaved={handleViewModified}
        />
      )}

      {duplicateViewTarget && (
        <SaveAsViewModal
          connectionId={duplicateViewTarget.connectionId}
          dbName={duplicateViewTarget.dbName}
          collection={duplicateViewTarget.viewOn}
          pipelineJson={duplicateViewTarget.pipelineJson}
          collation={duplicateViewTarget.collation}
          initialName={`${duplicateViewTarget.view}_copy`}
          title="Duplicate view"
          description={`A copy of ${duplicateViewTarget.view} on ${duplicateViewTarget.dbName}.${duplicateViewTarget.viewOn} with the same pipeline and collation.`}
          onClose={cancelDuplicateView}
          onCreated={handleViewDuplicated}
        />
      )}

      {dropCollTarget && (
        <DropCollectionConfirm
          connectionId={dropCollTarget.connectionId}
          dbName={dropCollTarget.dbName}
          collection={dropCollTarget.collection}
          readOnly={readOnlyOf(dropCollTarget.connectionId)}
          returnFocusTo={menuTrigger}
          onCancel={cancelDropColl}
          onDropped={handleCollectionDropped}
        />
      )}

      {importTarget && (
        <ImportDialog
          connectionId={importTarget.connectionId}
          dbName={importTarget.dbName}
          collection={importTarget.collection}
          readOnly={readOnlyOf(importTarget.connectionId)}
          returnFocusTo={menuTrigger}
          onClose={closeImport}
          onImported={handleImported}
          onPartialImport={handleImported}
          onUndone={handleImported}
        />
      )}

      {dropDbTarget && (
        <DropDatabaseConfirm
          connectionId={dropDbTarget.connectionId}
          dbName={dropDbTarget.dbName}
          readOnly={readOnlyOf(dropDbTarget.connectionId)}
          returnFocusTo={menuTrigger}
          onCancel={cancelDropDb}
          onDropped={handleDatabaseDropped}
        />
      )}
    </div>
  );
}

interface NavRowProps {
  rows: TreeRow[];
  focusedId: string | null;
  focusedConnectionId: string | null;
  activeDbName: string | null;
  isConnected: boolean;
  subtreeSpine: string;
  spineFor: (conn: ConnectionSummary) => string;
  T: Theme;
  onOpenServer?: (connectionId: string) => void;
  setFocusedId: (id: string | null) => void;
  toggleConnection: (id: string) => void;
  toggleDb: (db: string) => void;
  refreshDb: (connectionId: string, db: string) => void;
  clearFilter: () => void;
  /** Cancels an in-flight connect — this is `mongo:disconnect`. */
  cancelConnection: (connectionId: string) => void;
  retryConnection: (connectionId: string) => void;
  /** Opens the edit form with the password field focused (#396). */
  reenterPassword?: DbCollectionNavigatorProps['onEditConnection'];
  retryDatabases: (connectionId: string) => void;
  onCreateCollection: (connectionId: string, dbName: string) => void;
  handleCollClick: (e: React.MouseEvent, row: Extract<TreeRow, { kind: 'coll' }>) => void;
  onRowContextMenu: (e: React.MouseEvent, row: TreeRow) => void;
  /** The expanded Connection's effective Notes, read through the shared store. */
  notes: readonly EffectiveNote[];
  /** The Connection those Notes belong to; a row of any other Connection shows none. */
  notesConnectionId: string | null;
}

function NavRowImpl({
  index,
  style,
  rows,
  focusedId,
  focusedConnectionId,
  activeDbName,
  isConnected,
  subtreeSpine,
  spineFor,
  T,
  onOpenServer,
  setFocusedId,
  toggleConnection,
  toggleDb,
  refreshDb,
  clearFilter,
  cancelConnection,
  retryConnection,
  reenterPassword,
  retryDatabases,
  onCreateCollection,
  handleCollClick,
  onRowContextMenu,
  notes,
  notesConnectionId,
}: RowComponentProps<NavRowProps>) {
  const row = rows[index]!;
  // #66 — guarded by `isNavigableRow` too: only these three kinds carry the
  // `id`/outline `isFocused` drives (see the `activeDescendantId` comment above).
  const isFocused = isNavigableRow(row) && row.id === focusedId;
  let content: React.ReactNode;
  if (row.kind === 'connection') {
    content = (
      <ConnectionRow
        T={T}
        id={navigatorRowDomId(row.id)}
        conn={row.conn}
        isPinned={row.isPinned}
        isConnected={row.isConnected}
        isExpanded={row.isExpanded}
        dbCount={row.dbCount}
        errorRowId={row.errorRowId}
        isFocused={isFocused}
        onClick={() => {
          setFocusedId(row.id);
          toggleConnection(row.conn.id);
        }}
        onCancel={() => cancelConnection(row.conn.id)}
        onOpenServer={onOpenServer && (() => onOpenServer(row.conn.id))}
        onContextMenu={(e) => onRowContextMenu(e, row)}
      />
    );
  } else if (row.kind === 'conn-error') {
    content = (
      <ConnErrorRow
        T={T}
        row={row}
        onRetry={() =>
          row.retry === 'connect'
            ? retryConnection(row.conn.id)
            : retryDatabases(row.conn.id)
        }
        onReenterPassword={
          reenterPassword &&
          ((el) => reenterPassword(row.conn.id, el, { focus: 'password' }))
        }
      />
    );
  } else if (row.kind === 'db') {
    content = (
      <DbRow
        T={T}
        row={row}
        isActiveDb={
          row.connectionId === focusedConnectionId && row.db.name === activeDbName
        }
        isFocused={isFocused}
        dimmed={!isConnected}
        onClick={() => {
          setFocusedId(row.id);
          toggleDb(row.db.name);
        }}
        onContextMenu={(e) => onRowContextMenu(e, row)}
        onRefresh={() => refreshDb(row.connectionId, row.db.name)}
        onCreateCollection={() => onCreateCollection(row.connectionId, row.db.name)}
        note={row.connectionId === notesConnectionId ? noteFor(notes, row.db.name)?.text : undefined}
      />
    );
  } else if (row.kind === 'section-divider') {
    content = <div aria-hidden data-testid="nav-section-divider" style={{ height: 1, margin: '4px 10px', background: T.border }} />;
  } else if (row.kind === 'skeleton') {
    content = <SkeletonRow T={T} />;
  } else if (row.kind === 'db-skeleton') {
    content = <DbSkeletonRow T={T} index={row.index} />;
  } else if (row.kind === 'db-empty') {
    content = (
      <div style={{ padding: '6px 10px 6px 32px', color: T.textMuted, fontSize: T.fsSm }}>
        {row.text}
      </div>
    );
  } else if (row.kind === 'filter-empty') {
    content = (
      <div data-testid="nav-filter-empty" style={{ padding: '6px 10px 6px 32px', color: T.textMuted, fontSize: T.fsSm }}>
        <div style={{ marginBottom: 6, overflowWrap: 'anywhere' }}>{row.text}</div>
        <Button type="button" variant="default" size="compact-xs" fz={T.fsXs} c={T.text} onClick={clearFilter}>
          Clear filter
        </Button>
      </div>
    );
  } else if (row.kind === 'coll-empty') {
    content = (
      <div
        style={{
          padding: '4px 10px 4px 46px',
          fontSize: T.fsXs,
          color: T.textMuted,
          fontStyle: 'italic',
        }}
      >
        No collections
      </div>
    );
  } else {
    content = (
      <CollRow
        T={T}
        row={row}
        isFocused={isFocused}
        dimmed={!isConnected}
        onClick={(e) => handleCollClick(e, row)}
        onContextMenu={(e) => onRowContextMenu(e, row)}
        note={row.connectionId === notesConnectionId ? noteFor(notes, row.dbName, row.coll.name)?.text : undefined}
      />
    );
  }
  // An error row reads its own Connection's rail, not subtreeSpine — it can
  // sit under a root that isn't the expanded one.
  const spine =
    row.kind === 'connection' || row.kind === 'conn-error'
      ? spineFor(row.conn)
      : row.kind === 'section-divider'
        ? T.border // belongs to no Connection, whichever root is expanded
        : subtreeSpine;
  return (
    <div style={{ ...style, borderLeft: `${SPINE_WIDTH}px solid ${spine}` }}>
      {content}
    </div>
  );
}

// All fields of NavRowProps are memoized at the call site (see `rowProps`
// above), so a plain shallow comparison correctly skips a row whenever
// nothing it actually reads has changed.
const NavRow = React.memo(NavRowImpl);

function DbSkeletonRow({ T, index }: { T: Theme; index: number }) {
  return (
    <div
      data-testid="nav-db-skeleton"
      style={{
        display: 'flex',
        alignItems: 'center',
        padding: '4px 10px 4px 28px',
      }}
    >
      <span
        style={{
          height: 10,
          width: 110 + index * 12,
          background: T.surfaceRaised,
          border: `1px solid ${T.border}`,
          borderRadius: T.rx,
          // T153 contrast audit: non-text shimmer block, not read as text — exempt from AA.
          opacity: 0.6,
        }}
      />
    </div>
  );
}

function SkeletonRow({ T }: { T: Theme }) {
  return (
    <div
      data-testid="nav-coll-skeleton"
      style={{
        display: 'flex',
        alignItems: 'center',
        padding: '4px 10px 4px 46px',
      }}
    >
      <span
        style={{
          height: 9,
          width: 90,
          background: T.surfaceRaised,
          border: `1px solid ${T.border}`,
          borderRadius: T.rx,
          // T153 contrast audit: non-text shimmer block, not read as text — exempt from AA.
          opacity: 0.6,
        }}
      />
    </div>
  );
}

/**
 * A failure on the root it happened to. Deliberately not a
 * colour-only signal: the heading is a sentence, the driver's own message is
 * printed in full, and the Retry names the Connection it acts on, so a person
 * reading five roots knows which one is down without matching hues.
 */
function ConnErrorRow({
  T,
  row,
  onRetry,
  onReenterPassword,
}: {
  T: Theme;
  row: Extract<TreeRow, { kind: 'conn-error' }>;
  onRetry: () => void;
  onReenterPassword?: (trigger: HTMLElement) => void;
}) {
  // Both open the form on its Authentication tab: a rejected password and one
  // this install cannot decrypt are fixed in the same field.
  const label =
    row.code === 'AUTH' ? 'Edit credentials…' : row.code === 'SECRET_UNREADABLE' ? 'Re-enter password' : null;
  const credentials = label !== null && onReenterPassword && {
    first: row.code === 'AUTH',
    button: (
      <Button
        type="button"
        variant={row.code === 'AUTH' ? 'filled' : 'default'}
        size="compact-xs"
        fz={T.fsXs}
        c={row.code === 'AUTH' ? undefined : T.text}
        aria-label={`${label.replace('…', '')} for ${row.conn.name}`}
        onClick={(e) => {
          e.stopPropagation();
          onReenterPassword(e.currentTarget);
        }}
      >
        {label}
      </Button>
    ),
  };
  return (
    <div
      id={navigatorRowDomId(row.id)}
      role="alert"
      data-testid="nav-connection-error"
      data-connection-id={row.conn.id}
      style={{
        margin: '4px 10px 6px 22px',
        padding: 8,
        border: `1px solid ${T.borderMed}`,
        borderRadius: T.rs,
        background: T.surfaceRaised,
        fontSize: T.fsSm,
      }}
    >
      <div style={{ color: T.warnText, marginBottom: 4, fontWeight: 600 }}>
        {row.title}
      </div>
      <div style={{ color: T.textMuted, marginBottom: 6, overflowWrap: 'anywhere' }}>
        {row.message}
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: T.gapSm }}>
        {/* Retrying the same wrong password fails the same way, so the fix comes first. */}
        {credentials && credentials.first && credentials.button}
        {/* A denied macOS keychain stays denied until relaunch, so Retry cannot succeed. */}
        {row.code !== 'KEYCHAIN_BLOCKED' && (
          <Button
            type="button"
            variant="default"
            size="compact-xs"
            fz={T.fsXs}
            c={T.text}
            aria-label={row.retryLabel}
            onClick={(e) => {
              e.stopPropagation();
              onRetry();
            }}
          >
            Retry
          </Button>
        )}
        {credentials && !credentials.first && credentials.button}
      </div>
    </div>
  );
}

function ConnectionRow({
  T,
  id,
  conn,
  isPinned,
  isConnected,
  isExpanded,
  dbCount,
  isFocused,
  errorRowId,
  onClick,
  onCancel,
  onOpenServer,
  onContextMenu,
}: {
  T: Theme;
  id: string;
  conn: ConnectionSummary;
  isPinned: boolean;
  isConnected: boolean;
  isExpanded: boolean;
  dbCount: number | null;
  isFocused: boolean;
  /** #66 — DOM id of this root's own conn-error row, when it has one. */
  errorRowId: string | null;
  onClick: () => void;
  onCancel: () => void;
  onOpenServer?: () => void;
  onContextMenu: (e: React.MouseEvent) => void;
}) {
  const [hovered, setHovered] = React.useState(false);
  const barVisible = hovered || isFocused;
  // Status is spoken in words, never colour alone (a11y).
  const statusWord = isConnected
    ? 'Connected'
    : conn.status === 'connecting'
      ? 'Connecting'
      : conn.status === 'error'
        ? 'Connection failed'
        : 'Not connected';
  return (
    <div
      id={id}
      role="treeitem"
      aria-level={1}
      aria-expanded={isExpanded}
      aria-label={`${conn.name}. ${statusWord}${isPinned ? '. Pinned' : ''}${conn.readOnly ? '. Read-only' : ''}${
        dbCount === null ? '' : `. ${countText(dbCount, 'database')}`
      }`}
      // #66 — names this root's own error message, when it has one, so a
      // keyboard/AT user landed on the root (not just on the Retry button)
      // hears why it failed, not just that it did.
      aria-describedby={errorRowId ?? undefined}
      data-testid="nav-connection"
      data-connection-id={conn.id}
      // #58 — no `tabIndex` here, not even -1. Per the HTML focusing-steps
      // algorithm any declared tabindex (negative included) makes an
      // element click-focusable, and with rows virtualized inside a
      // react-window `<List>` a row that holds real focus can unmount
      // mid-scroll, stranding focus on `<body>`. The container above keeps
      // real focus and `aria-activedescendant` (computed from `focusedId`)
      // names this row instead.
      onClick={onClick}
      onContextMenu={onContextMenu}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      title={statusWord}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: themeVars.gapXs,
        fontSize: T.fsSm,
        cursor: 'pointer',
        userSelect: 'none',
        minHeight: ROW_HEIGHT,
        boxSizing: 'border-box',
        padding: '4px 10px',
        color: isDormant(conn) ? T.textMuted : T.text,
        fontWeight: 600,
        outline: isFocused ? `1px solid ${T.accentBorder}` : 'none',
        outlineOffset: -1,
      }}
    >
      <span
        style={{
          display: 'inline-flex',
          width: 10,
          color: T.textGhost,
          transform: isExpanded ? 'rotate(0deg)' : 'rotate(-90deg)',
          transition: 'transform 120ms',
        }}
      >
        {I.chevD}
      </span>
      {/* Before the name, so the row's hover buttons never cover it (X30 §10.2). */}
      <ShareMarker connection={conn} />
      <ConnectionDot connection={conn} testId="nav-connection-dot" />
      <span
        style={{
          flex: 1,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
        }}
      >
        {conn.name}
        {conn.familyName && (
          <span data-testid="nav-connection-family" style={{ marginLeft: 6, fontWeight: 400, color: T.textMuted }}>
            {conn.familyName}
          </span>
        )}
      </span>
      {/* A closed root prints no word: its ring and muted text say it, and the name and tooltip spell it out. */}
      {(conn.status === 'connecting' || conn.status === 'error') && (
        <span style={{ fontSize: T.fsXs, color: T.textGhost }}>
          {conn.status === 'connecting' ? 'connecting' : 'failed'}
        </span>
      )}
      {/* Spec §4.3 — Cancel a connect that is still in flight, on the root
          itself. A word rather than an icon, and the accessible name says
          which Connection it drops: with five roots, "Cancel" alone is a
          question. `stopPropagation` keeps the click off the row's own
          expand/collapse. */}
      {conn.status === 'connecting' && (
        <Button
          type="button"
          variant="default"
          size="compact-xs"
          h={18}
          px={6}
          fz={T.fsXs}
          c={T.text}
          aria-label={`Cancel connecting to ${conn.name}`}
          onClick={(e) => {
            e.stopPropagation();
            onCancel();
          }}
          style={{ flexShrink: 0 }}
        >
          Cancel
        </Button>
      )}
      {/* On hover and on keyboard focus, as the database row's bar is. */}
      {barVisible && (
        <>
          {onOpenServer && (
            <Button
              type="button"
              variant="default"
              size="compact-xs"
              h={18}
              px={6}
              fz={T.fsXs}
              c={T.text}
              aria-label={`Server overview for ${conn.name}`}
              onClick={(e) => {
                e.stopPropagation();
                onOpenServer();
              }}
              style={{ flexShrink: 0 }}
            >
              Server
            </Button>
          )}
          <HoverBarButton
            T={T}
            label={`Actions for ${conn.name}`}
            icon={<IconDots size={14} />}
            onClick={(e) => {
              e.stopPropagation();
              onContextMenu(e);
            }}
          />
        </>
      )}
      {dbCount !== null && !barVisible && <CountBadge T={T} n={dbCount} noun="database" />}
      {/* Last, so they line up from root to root whatever the row shows before them. */}
      {isPinned && (
        <span aria-hidden data-testid="nav-connection-pin" title="Pinned" style={{ display: 'flex', flexShrink: 0, color: T.textMuted }}>
          <IconPinFilled size={11} />
        </span>
      )}
      {conn.readOnly && <ReadOnlyBadge />}
    </div>
  );
}

/** The digit, with what it counts as its tooltip and its accessible text. */
function CountBadge({ T, n, noun }: { T: Theme; n: number; noun: string }) {
  return (
    <span title={countText(n, noun)} style={{ fontSize: T.fsXs, color: T.textGhost }}>
      <span aria-hidden>{n}</span>
      <VisuallyHidden>{countText(n, noun)}</VisuallyHidden>
    </span>
  );
}

function DbRow({
  T,
  row,
  isActiveDb,
  isFocused,
  dimmed,
  onClick,
  onContextMenu,
  onRefresh,
  onCreateCollection,
  note,
}: {
  T: Theme;
  row: Extract<TreeRow, { kind: 'db' }>;
  /** The Database's Note, shown as the row's tooltip. */
  note?: string;
  isActiveDb: boolean;
  isFocused: boolean;
  dimmed: boolean;
  onClick: () => void;
  onContextMenu: (e: React.MouseEvent) => void;
  onRefresh: () => void;
  onCreateCollection: () => void;
}) {
  const [hovered, setHovered] = React.useState(false);
  const barVisible = hovered || isFocused;
  return (
    <div
      id={navigatorRowDomId(row.id)}
      role="treeitem"
      aria-level={2}
      aria-expanded={row.isExpanded}
      data-testid={`nav-db-${row.db.name}`}
      title={note}
      // #58 — see ConnectionRow's comment: no `tabIndex`, real focus stays
      // on the container, this row is only named via `aria-activedescendant`.
      onClick={onClick}
      onContextMenu={onContextMenu}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: themeVars.gapXs,
        fontSize: T.fsSm,
        cursor: 'pointer',
        userSelect: 'none',
        minHeight: ROW_HEIGHT,
        boxSizing: 'border-box',
        padding: '4px 6px 4px 18px',
        color: !dimmed && isActiveDb ? T.text : T.textMuted,
        // Weight, not a fill: only the Focused Tab's collection is filled.
        fontWeight: isActiveDb ? 600 : 500,
        outline: isFocused ? `1px solid ${T.accentBorder}` : 'none',
        outlineOffset: -1,
      }}
    >
      <span
        style={{
          display: 'inline-flex',
          width: 10,
          color: T.textGhost,
          transform: row.isExpanded ? 'rotate(0deg)' : 'rotate(-90deg)',
          transition: 'transform 120ms',
        }}
      >
        {I.chevD}
      </span>
      <span style={{ display: 'inline-flex', color: T.textGhost }}>{I.db}</span>
      <span
        style={{
          flex: 1,
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
        }}
      >
        {row.db.name}
      </span>
      {/* Hover action bar */}
      <div
        aria-hidden={!barVisible}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: themeVars.gapXs,
          visibility: barVisible ? 'visible' : 'hidden',
          opacity: barVisible ? 1 : 0,
          transition: 'opacity 80ms',
        }}
      >
        <HoverBarButton
          T={T}
          label="Create collection"
          icon={I.plus}
          onClick={(e) => {
            e.stopPropagation();
            onCreateCollection();
          }}
        />
        <HoverBarButton
          T={T}
          label="Refresh collections"
          icon={I.sync}
          onClick={(e) => {
            e.stopPropagation();
            onRefresh();
          }}
        />
      </div>
      {row.count !== null && !barVisible && !row.refreshing && (
        <CountBadge T={T} n={row.count} noun="collection" />
      )}
      {row.refreshing && (
        <span
          data-testid={`nav-db-spinner-${row.db.name}`}
          role="status"
          aria-label="Refreshing collections"
          style={{
            display: 'inline-flex',
            color: T.textGhost,
            animation: 'spin 0.7s linear infinite',
          }}
        >
          {I.sync}
        </span>
      )}
    </div>
  );
}

function HoverBarButton({
  T,
  label,
  icon,
  onClick,
}: {
  T: Theme;
  label: string;
  icon: React.ReactNode;
  onClick: (e: React.MouseEvent) => void;
}) {
  return (
    <RowTooltip label={label}>
      <ActionIcon
        variant="subtle"
        color="gray"
        size={20}
        // The CSS variables (not an inline `c`) so the hover brightening the
        // old onMouseEnter handler did stays a stylesheet :hover rule.
        style={{
          '--ai-color': T.textMuted,
          '--ai-hover-color': T.text,
          '--ai-hover': T.surface,
        } as React.CSSProperties}
        aria-label={label}
        onClick={onClick}
      >
        {icon}
      </ActionIcon>
    </RowTooltip>
  );
}

/** The kind of Collection, when it is not a plain one, then its Note. */
function collTitle(coll: CollectionInfo, note: string | undefined): string | undefined {
  const kind =
    coll.type === 'view'
      ? 'View'
      : coll.type === 'timeseries'
        ? 'Time-series'
        : coll.capped
          ? 'Capped collection'
          : undefined;
  if (kind && note) return `${kind}\n${note}`;
  return kind ?? note;
}

function CollRow({
  T,
  row,
  isFocused,
  dimmed,
  onClick,
  onContextMenu,
  note,
}: {
  T: Theme;
  row: Extract<TreeRow, { kind: 'coll' }>;
  /** The Collection's Note, appended to the row's tooltip. */
  note?: string;
  isFocused: boolean;
  dimmed: boolean;
  onClick: (e: React.MouseEvent) => void;
  onContextMenu: (e: React.MouseEvent) => void;
}) {
  const { coll, isActive, hasOpenTab } = row;
  const icon =
    coll.type === 'view'
      ? I.view
      : coll.type === 'timeseries'
        ? I.timeseries
        : I.coll;
  return (
    <div
      id={navigatorRowDomId(row.id)}
      role="treeitem"
      aria-level={3}
      aria-selected={isActive}
      data-testid={`nav-coll-${row.dbName}-${coll.name}`}
      // #58 — see ConnectionRow's comment: no `tabIndex`, real focus stays
      // on the container, this row is only named via `aria-activedescendant`.
      onClick={onClick}
      onContextMenu={onContextMenu}
      title={collTitle(coll, note)}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: themeVars.gapXs,
        fontSize: T.fsSm,
        cursor: 'pointer',
        userSelect: 'none',
        minHeight: ROW_HEIGHT,
        boxSizing: 'border-box',
        padding: '3px 10px 3px 46px',
        color: !dimmed && isActive ? T.accentInk : T.textMuted,
        // The one fill in the tree: the Focused Tab's collection.
        background: isActive ? T.accentSoft : 'transparent',
        fontWeight: isActive ? 600 : 400,
        outline: isFocused ? `1px solid ${T.accentBorder}` : 'none',
        outlineOffset: -1,
      }}
    >
      <span
        style={{
          display: 'inline-flex',
          color: isActive ? T.accentInk : T.textGhost,
          flexShrink: 0,
        }}
      >
        {icon}
      </span>
      <span
        style={{
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
          flex: 1,
        }}
      >
        {coll.name}
      </span>
      {(coll.type !== 'collection' || coll.capped) && (
        <span
          style={{
            fontSize: T.fsXs,
            textTransform: 'uppercase',
            letterSpacing: 0.5,
            padding: '0 4px',
            border: `1px solid ${T.border}`,
            borderRadius: T.rx,
            color: T.textGhost,
            background: T.surface,
          }}
        >
          {coll.type === 'view' ? 'VIEW' : coll.type === 'timeseries' ? 'TS' : 'CAPPED'}
        </span>
      )}
      {hasOpenTab && !isActive && (
        <span
          data-testid="nav-open-tab-dot"
          title="Open in a tab"
          style={{
            width: 5,
            height: 5,
            borderRadius: '50%',
            background: T.accent,
            flexShrink: 0,
          }}
        >
          <VisuallyHidden>Open in a tab</VisuallyHidden>
        </span>
      )}
    </div>
  );
}

