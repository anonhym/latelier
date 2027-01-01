import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AggregationTabState,
  CollectionTab,
  CollectionTabState,
  CollectionView,
  ResultViewMode,
  ScriptTab,
  ScriptTabState,
  ServerSection,
  ServerTab,
  ServerTabState,
  WorkspaceTab,
} from '@shared/types';
import { DEFAULT_AGGREGATION_TAB_STATE } from '@shared/defaults';
import type { AggregationSeed, IpcError } from '@shared/ipc';
import { confirmDestructive } from '../utils/confirm';
import { api, getErrorMessage, isIpcError } from '../api/atelier';
import { logFailure } from '../utils/rendererLog';
import { notify } from '../theme/notifications';
import { applyPendingPatches, carryResultFields, stripResultPatch } from './tabResultCarry';
import { registerFlusher } from './pendingFlush';
import { keepsPreview, nextScriptTitle } from '../pages/Workspace/tabActions';
import { migrateHiddenColumns, migrateHiddenSeed, migrationPatch } from '../pages/Workspace/projectionWriter';
import { forgetScroll } from '../pages/Workspace/views/scrollMemory';
import { forgetPasteWarning } from './pasteWarning';
import { forgetDiscovery } from './referenceDiscovery';
import { closedTabOf, pushClosed, liveClosed, withoutClosed, type ClosedTab } from './closedTabs';
import { useFirstSteps } from '../features/firstSteps/FirstStepsContext';

/**
 * Global sticky-default prefs key (T0.5 / W07 §1). Stores the last page size
 * the user picked in the `ResultBar` size selector; brand-new collection tabs
 * seed their `pageSize` from it via `openCollection`'s `initialState`. Follows
 * the `ui.workspace.*` prefs-key convention used for `sidebarCollapsed` /
 * `leftWidth` / `shellSplit` / `innerHSplit` in `Workspace.tsx`.
 *
 * This is distinct from a tab's own persisted `pageSize` (which lives in
 * `workspace_tabs.state_json` via the debounced `patchCollectionState`, same
 * as `page`) — the pref only seeds the initial value for tabs that don't
 * already have one.
 */
export const DEFAULT_PAGE_SIZE_PREF_KEY = 'ui.workspace.defaultPageSize';

/**
 * Canonical page-size option set (W07 §2/§5, T0.5). Single source of truth —
 * `ResultBar`'s selector imports this instead of keeping its own copy, and
 * `openCollection` below validates the stored pref against it so a
 * corrupted/out-of-range value (e.g. from a hand-edited `app_state` row)
 * can't seed a tab with an unbounded page size.
 */
export const PAGE_SIZE_OPTIONS = [10, 25, 50, 100, 250, 500] as const;

/** Settings' "default result view": seeds a brand-new collection tab's `view`. */
export const DEFAULT_VIEW_PREF_KEY = 'ui.workspace.defaultView';

/** Result views, in the order Settings lists them. */
export const RESULT_VIEW_OPTIONS = ['Table', 'Tree', 'JSON'] as const satisfies readonly ResultViewMode[];

export interface WorkspaceTabsState {
  tabs: WorkspaceTab[];
  activeId: string | null;
  loading: boolean;
  error: IpcError | null;
  refresh: () => Promise<void>;
  /**
   * W01 §14.9 — the one tab a single navigator click opens, replaced by the
   * next such click until something keeps it. Renderer memory only: after a
   * relaunch every restored tab is kept.
   */
  previewId: string | null;
  /** Draws the preview tab upright for good; a no-op for any other tab. */
  keepTab: (id: string) => void;
  /**
   * `preview`: open as the preview tab, replacing the current one. A
   * collection that already has a tab is focused either way, and any open
   * that is not a preview keeps the tab it lands on.
   */
  openCollection: (input: {
    connectionId: string;
    dbName: string;
    collection: string;
    reuseExisting?: boolean;
    preview?: boolean;
    /**
     * Seeds a brand-new tab's state at creation in main, over the sticky
     * defaults, so it never depends on a render. Ignored when the open lands
     * on an existing tab.
     */
    initialState?: Partial<CollectionTabState>;
  }) => Promise<CollectionTab>;
  /**
   * Opens the collection's Aggregation view. With a `savedId`, a `name` or an
   * `initialState`, main replaces the pipeline on the collection's open tab, so
   * a tab with unsaved pipeline edits asks first; `null` when the user keeps
   * them instead.
   */
  openAggregation: (input: {
    connectionId: string;
    dbName: string;
    collection: string;
    savedId?: string;
    name?: string;
    initialState?: AggregationSeed;
  }) => Promise<CollectionTab | null>;
  /** With a `savedId`, opens that Saved Script, or focuses the tab it is open in (W20 §4). */
  openScript: (input: {
    connectionId: string;
    savedId?: string;
    initialState?: Partial<ScriptTabState>;
  }) => Promise<ScriptTab>;
  /** C05 §11 — opens or focuses the Connection's server tab. */
  openServer: (input: { connectionId: string; section?: ServerSection }) => Promise<ServerTab>;
  /**
   * Closes one tab. A script tab holding source says so in a toast with Undo,
   * and every tab closed this way joins the reopen list (W01 §14.8).
   */
  close: (id: string) => Promise<void>;
  /** How many closed tabs `reopenClosed` can still bring back (before the Connection check). */
  closedCount: number;
  /**
   * W01 §14.8 — reopens the newest closed tab whose Connection `isLive`, with
   * its state. False when there was nothing to reopen.
   */
  reopenClosed: (isLive: (connectionId: string) => boolean) => Promise<boolean>;
  /**
   * X16 §7 — close one Connection's tabs. This inverts the old
   * `closeAll(keepConnectionId?)`, whose meaning was "close every tab NOT on
   * this Connection": that was the single-Connection switch teardown, and
   * switching no longer closes anything. The only callers left are the two
   * that destroy a Connection — Disconnect and Delete — and each owns exactly
   * its own tabs. Renamed rather than inverted in place: a `closeAll` that
   * spares every other Connection is a name that lies at the call site, and
   * `closeForNamespace` below already sets the naming pattern.
   */
  closeForConnection: (connectionId: string) => Promise<void>;
  /**
   * N0.5 — close every open collection tab pointing at a namespace that was
   * just dropped (a specific collection, or every collection in a dropped
   * database when `collection` is omitted). A tab with unsaved aggregation
   * pipeline edits (`state.aggregation.dirty`) prompts for confirmation
   * first, same as the manual tab-close guard in `Workspace.tsx`.
   */
  closeForNamespace: (input: {
    connectionId: string;
    dbName: string;
    collection?: string;
  }) => Promise<void>;
  /**
   * N0.5 — re-point any open tab on a renamed collection to its new name in
   * place (preserving query/filter/pagination state) via `tabs:collectionRenamed`.
   */
  retargetCollection: (input: {
    connectionId: string;
    dbName: string;
    collection: string;
    newCollection: string;
  }) => Promise<boolean>;
  setActive: (id: string) => Promise<void>;
  setActiveView: (id: string, view: CollectionView) => void;
  reorder: (orderedIds: string[]) => Promise<void>;
  setPinned: (id: string, pinned: boolean) => Promise<void>;
  /**
   * Patch the state of a collection tab. Writes through to main via a 250ms
   * debounce to avoid hammering SQLite on fast UI updates.
   */
  patchCollectionState: (id: string, patch: Partial<CollectionTabState>) => void;
  /**
   * Functional-updater variant of `patchCollectionState`. The callback
   * receives the latest merged state (current state plus any pending,
   * unflushed patches) so a "read-modify-write" sequence run inside the
   * 250ms debounce window doesn't clobber prior updates. Use this for
   * any patch that depends on existing values — column widths,
   * expanded-row sets, the nested `schema` blob — so two callbacks
   * firing in the same tick can each see the other's changes.
   */
  patchCollectionStateWith: (
    id: string,
    fn: (prev: CollectionTabState) => Partial<CollectionTabState>,
  ) => void;
  /**
   * Patch the nested aggregation sub-view state. Convenience wrapper around
   * `patchCollectionState` that merges into `state.aggregation`.
   */
  patchAggregationState: (id: string, patch: Partial<AggregationTabState>) => void;
  /**
   * Patch a script tab's state (W12). Same 250ms debounced write-through
   * as collection-tab patches.
   */
  patchScriptState: (id: string, patch: Partial<ScriptTabState>) => void;
  patchServerState: (id: string, patch: Partial<ServerTabState>) => void;
}

const DEBOUNCE_MS = 250;

function isNoOpPatch<S extends Record<string, unknown>>(
  state: S,
  patch: Partial<S>,
): boolean {
  for (const key of Object.keys(patch) as Array<keyof S>) {
    if (patch[key] !== state[key]) return false;
  }
  return true;
}

export function useWorkspaceTabs(): WorkspaceTabsState {
  const [tabs, setTabs] = useState<WorkspaceTab[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<IpcError | null>(null);
  const tabsRef = useRef<WorkspaceTab[]>([]);
  useEffect(() => {
    tabsRef.current = tabs;
  }, [tabs]);

  // Pending patches accumulate as a partial CollectionTabState per tab id;
  // the flush merges them server-side via `tabs.update`.
  const pendingPatches = useRef<Map<string, Partial<CollectionTabState>>>(
    new Map(),
  );
  const flushTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Tabs main has closed. Their pending edits are dropped, and an edit that
  // lands after the close (a run still in flight) is never sent: main has no
  // such tab, so the save could only fail. Ids are never reused.
  const closedIds = useRef<Set<string>>(new Set());
  const forgetClosed = useCallback((id: string) => {
    closedIds.current.add(id);
    pendingPatches.current.delete(id);
  }, []);

  /** The closes main has not answered yet, by tab. */
  const closingInMain = useRef(new Map<string, Promise<void>>());

  const saveFailureShown = useRef(false);
  // Sends every pending patch now, dropping the debounce, and resolves once
  // each save has succeeded or failed. Each `tabs.update` is dispatched
  // synchronously, so a caller that is about to lose the page (unmount,
  // `pagehide`) has its edits on the wire before it returns.
  const flushNow = useCallback(async (): Promise<void> => {
    if (flushTimer.current) {
      clearTimeout(flushTimer.current);
      flushTimer.current = null;
    }
    // A tab main is closing keeps its edits here: a save would reach main after
    // the close, and they are still owed if the close fails.
    const due = [...pendingPatches.current.entries()].filter(([id]) => !closingInMain.current.has(id));
    for (const [id] of due) pendingPatches.current.delete(id);
    const entries = due.filter(([id]) => !closedIds.current.has(id));
    await Promise.all(
      entries.map(async ([id, patch]) => {
        // Result documents stay in renderer memory; main strips them too,
        // this only avoids shipping them over IPC on every run.
        const state = stripResultPatch(patch);
        if (Object.keys(state).length === 0) return;
        try {
          await api.tabs.update(id, { state });
          saveFailureShown.current = false;
        } catch {
          // The tab keeps working in memory; only its saved copy is
          // behind, so tell the user once per outage, not on every flush.
          if (saveFailureShown.current) return;
          saveFailureShown.current = true;
          notify.error('Tab changes could not be saved');
        }
      }),
    );
  }, []);

  const scheduleFlush = useCallback(() => {
    if (flushTimer.current) return;
    flushTimer.current = setTimeout(() => void flushNow(), DEBOUNCE_MS);
  }, [flushNow]);

  // Every close goes through here. A tab stays listed until the list is read
  // again, so the user can close one that a single click is already replacing:
  // main is asked once, and a tab it no longer has is closed.
  const closeInMain = useCallback(
    (id: string): Promise<void> => {
      if (closedIds.current.has(id)) return Promise.resolve();
      const underWay = closingInMain.current.get(id);
      if (underWay) return underWay;
      const ask = async () => {
        try {
          await api.tabs.close(id);
        } catch (err) {
          if (!isIpcError(err) || err.code !== 'NOT_FOUND') throw err;
        }
        forgetClosed(id);
      };
      const started = ask().finally(() => {
        closingInMain.current.delete(id);
        if (pendingPatches.current.has(id)) scheduleFlush();
      });
      closingInMain.current.set(id, started);
      return started;
    },
    [forgetClosed, scheduleFlush],
  );

  const activeId = tabs.find((t) => t.isActive)?.id ?? null;

  const [previewId, setPreviewId] = useState<string | null>(null);
  const previewRef = useRef<string | null>(null);
  const setPreview = useCallback((id: string | null) => {
    previewRef.current = id;
    setPreviewId(id);
  }, []);
  const keepTab = useCallback(
    (id: string) => {
      if (previewRef.current === id) setPreview(null);
    },
    [setPreview],
  );
  // The tabs the last list returned, pending patches applied. `tabsRef` only
  // catches up after a render, too late for an open straight after another.
  const listed = useRef<readonly WorkspaceTab[]>([]);
  // Opens run one at a time, so each reads the preview and the open tabs as
  // the one before left them, whatever order main answers in.
  const openChain = useRef<Promise<unknown>>(Promise.resolve());

  const refresh = useCallback(async () => {
    try {
      // Main handles the list and the updates in dispatch order, so a flush
      // that fires while the list is in flight leaves its patch out of the
      // answer and already out of `pendingPatches`: snapshot before dispatch.
      const before = new Map(pendingPatches.current);
      const list = await api.tabs.list();
      // The list lags local state by whatever is still in the debounce, so
      // layer those patches back on first. Listed tabs also carry no result
      // documents (never persisted); keep the in-memory ones of tabs that
      // were already open.
      const current = applyPendingPatches(
        applyPendingPatches(list, before),
        pendingPatches.current,
      );
      // Tabs saved with a hidden-column list get the projection that hides the
      // same fields (W14 §11.6); the saved copy follows so it happens once.
      const migrated = current.map((t): WorkspaceTab => {
        if (t.kind !== 'collection') return t;
        const state = migrateHiddenColumns(t.state);
        if (state === t.state) return t;
        api.tabs.update(t.id, { state: migrationPatch(state) }).catch((err: unknown) => {
          logFailure(`saving tab ${t.id} after moving its hidden columns into the projection`, err);
        });
        return { ...t, state };
      });
      // A tab gone from the list has closed, whoever closed it: main does so
      // itself when its Connection is deleted, or a rename lands on an open tab.
      const open = new Set(migrated.map((t) => t.id));
      for (const { id } of listed.current) {
        if (open.has(id)) continue;
        forgetPasteWarning(id);
        forgetDiscovery(id);
      }
      listed.current = migrated;
      setTabs((prev) => carryResultFields(prev, migrated));
      setError(null);
    } catch (e) {
      setError(isIpcError(e) ? e : { code: 'INTERNAL', message: String(e) });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    queueMicrotask(() => {
      void refresh();
    });
  }, [refresh]);

  const openCollectionTab = useCallback(
    async ({
      initialState: given,
      ...input
    }: {
      connectionId: string;
      dbName: string;
      collection: string;
      reuseExisting?: boolean;
      initialState?: Partial<CollectionTabState>;
    }) => {
      // Seed brand-new tabs from the sticky page-size default. A `null`
      // (never-set) pref is deliberately omitted rather than coerced to a
      // number — `WorkspaceStateService.openCollection` falls back to
      // `DEFAULT_COLLECTION_TAB_STATE.pageSize` (50) itself, which is what
      // keeps "default is 50" true for first-time users. The reuse-existing
      // path on the service ignores `initialState.pageSize` entirely, so an
      // already-open tab's own persisted page size is never clobbered.
      //
      // The pref is also validated against `PAGE_SIZE_OPTIONS` — not just
      // "any finite positive number" — so a corrupted or out-of-range stored
      // value can't seed a tab (and its find query's `limit`) with an
      // unbounded page size. An out-of-set value is treated the same as a
      // never-set pref: omit `initialState` and let the server default apply.
      const seed: Partial<Pick<CollectionTabState, 'pageSize' | 'view'>> = {};
      try {
        const pageSize = await api.prefs.get<number>(DEFAULT_PAGE_SIZE_PREF_KEY);
        if (
          typeof pageSize === 'number' &&
          Number.isFinite(pageSize) &&
          (PAGE_SIZE_OPTIONS as readonly number[]).includes(pageSize)
        ) {
          seed.pageSize = pageSize;
        }
      } catch (err) {
        // Best-effort: fall back to the server-side default.
        logFailure(`reading preference ${DEFAULT_PAGE_SIZE_PREF_KEY}`, err);
      }
      try {
        // Same rule as the page size: a value outside the enum is a never-set pref.
        const view = await api.prefs.get<string>(DEFAULT_VIEW_PREF_KEY);
        if ((RESULT_VIEW_OPTIONS as readonly unknown[]).includes(view)) {
          seed.view = view as ResultViewMode;
        }
      } catch (err) {
        logFailure(`reading preference ${DEFAULT_VIEW_PREF_KEY}`, err);
      }
      const merged = { ...seed, ...(given ? migrateHiddenSeed(given) : {}) };
      const initialState = Object.keys(merged).length > 0 ? merged : undefined;
      const tab = await api.tabs.openCollection({
        ...input,
        ...(initialState ? { initialState } : {}),
      });
      await refresh();
      return tab;
    },
    [refresh],
  );

  const { complete: completeFirstStep } = useFirstSteps();
  const openCollection: WorkspaceTabsState['openCollection'] = useCallback(
    ({ preview, ...input }) => {
      const run = async (): Promise<CollectionTab> => {
        if (!preview) {
          const tab = await openCollectionTab(input);
          keepTab(tab.id);
          return tab;
        }
        const before = new Set(listed.current.map((t) => t.id));
        const tab = await openCollectionTab({ ...input, reuseExisting: true });
        // Landing on a tab that was already open focuses it and leaves the
        // preview where it was.
        if (before.has(tab.id)) return tab;
        const replaced = previewRef.current;
        setPreview(tab.id);
        // The new tab is already in front, so closing the old one never
        // hands focus to a neighbour first.
        if (replaced && listed.current.some((t) => t.id === replaced)) {
          await closeInMain(replaced);
          await refresh();
        }
        return tab;
      };
      const result = openChain.current.then(run, run).then((tab) => {
        completeFirstStep('open-collection');
        return tab;
      });
      // The caller still gets the rejection through `result`; only the next
      // link must not inherit it.
      openChain.current = result.catch(() => undefined);
      return result;
    },
    [openCollectionTab, keepTab, setPreview, refresh, closeInMain, completeFirstStep],
  );

  const openAggregation: WorkspaceTabsState['openAggregation'] = useCallback(
    async (input) => {
      // With a saved pipeline, a name or seeded stages, main replaces the
      // aggregation on the collection's tab if one is open, so ask before
      // losing its unsaved edits, as closing that tab does.
      const replaces = Boolean(input.savedId || input.name || input.initialState);
      if (replaces) {
        const open = tabsRef.current.find(
          (t) =>
            t.kind === 'collection' &&
            t.connectionId === input.connectionId &&
            t.dbName === input.dbName &&
            t.collection === input.collection,
        );
        if (open?.kind === 'collection' && open.state.aggregation?.dirty) {
          const proceed = await confirmDestructive({
            title: 'Discard unsaved pipeline changes?',
            body: `Opening ${input.name ? `"${input.name}"` : 'this pipeline'} replaces the pipeline on "${input.dbName}.${input.collection}", which has edits that have not been saved.`,
            confirmLabel: 'Discard and open',
          });
          if (!proceed) return null;
        }
      }
      const tab = await api.tabs.openAggregation(input);
      // Main just overwrote these on the tab, so a patch still in the debounce
      // would otherwise be layered back over it (and later flushed over it).
      // Without a saved pipeline, name or seeded stages main keeps the
      // persisted aggregation, so the pending one is newer and stays.
      const pending = pendingPatches.current.get(tab.id);
      if (pending) {
        delete pending.activeView;
        if (replaces) delete pending.aggregation;
      }
      // Main switched the view without a patch; a view change keeps the tab.
      keepTab(tab.id);
      await refresh();
      completeFirstStep('open-collection');
      return tab;
    },
    [refresh, keepTab, completeFirstStep],
  );

  // Every open tab as of now: the rendered ones (renames included), plus any
  // the last list returned that no render has shown yet, pending patches on top.
  const openTabsNow = useCallback((): WorkspaceTab[] => {
    const rendered = new Set(tabsRef.current.map((t) => t.id));
    const fresh = listed.current.filter((t) => !rendered.has(t.id));
    return applyPendingPatches([...tabsRef.current, ...fresh], pendingPatches.current);
  }, []);

  const openScript: WorkspaceTabsState['openScript'] = useCallback(
    async (input) => {
      // Main finds the tab a Saved Script is open in by its stored link, and the
      // link of a script saved a moment ago may still be in the debounce.
      if (input.savedId) await flushNow();
      const tab = await api.tabs.openScript(
        input.savedId
          ? { connectionId: input.connectionId, savedId: input.savedId }
          : { ...input, initialState: { title: nextScriptTitle(openTabsNow()), ...input.initialState } },
      );
      await refresh();
      return tab;
    },
    [refresh, openTabsNow, flushNow],
  );

  const openServer: WorkspaceTabsState['openServer'] = useCallback(
    async ({ connectionId, section }) => {
      let tab = await api.tabs.openServer({ connectionId });
      // Written through main rather than `patchServerState`: the tab is not in
      // local state until the refresh below has rendered.
      if (section && section !== tab.state.section) {
        tab = (await api.tabs.update(tab.id, { state: { section } })) as ServerTab;
      }
      await refresh();
      return tab;
    },
    [refresh],
  );

  // W01 §14.8: renderer memory, newest first, capped. A ref for the list (a
  // close and a reopen read it at call time) and a count for what draws.
  const closedList = useRef<ClosedTab[]>([]);
  const [closedCount, setClosedCount] = useState(0);
  const setClosedList = useCallback((next: ClosedTab[]) => {
    closedList.current = next;
    setClosedCount(next.length);
  }, []);
  // Set below, once the opens it needs exist: `close`'s Undo calls it.
  const reopenAndForget = useRef<(entry: ClosedTab) => Promise<boolean>>(() => Promise.resolve(false));

  const noteClosed = useCallback(
    (closing: WorkspaceTab) => {
      forgetScroll(closing.id);
      const entry = closedTabOf(closing);
      setClosedList(pushClosed(closedList.current, entry));
      return entry;
    },
    [setClosedList],
  );

  const closeOnce = useCallback(
    async (id: string) => {
      keepTab(id);
      const closing = openTabsNow().find((t) => t.id === id);
      await closeInMain(id);
      // Recorded the moment main has closed it, before the refresh: from here
      // the renderer's copy of the source is the only one left.
      const entry = closing ? noteClosed(closing) : null;
      await refresh();
      // A script is the one thing a user writes freehand and cannot get back.
      if (entry && entry.kind === 'script' && entry.state.source.trim() !== '') {
        notify.info('Script tab closed', {
          action: {
            label: 'Undo',
            onClick: () => {
              void reopenAndForget.current(entry).catch((err) => notify.error(getErrorMessage(err, 'Could not reopen the script tab')));
            },
          },
        });
      }
    },
    [refresh, keepTab, openTabsNow, noteClosed, closeInMain],
  );

  // A tab stays listed until main has closed it and the list is read again. A
  // second ⌘W or × in between joins the close under way: main no longer knows
  // the tab and would refuse it.
  const closing = useRef(new Map<string, Promise<void>>());
  const close = useCallback(
    (id: string): Promise<void> => {
      const underWay = closing.current.get(id);
      if (underWay) return underWay;
      const started = closeOnce(id).finally(() => closing.current.delete(id));
      closing.current.set(id, started);
      return started;
    },
    [closeOnce],
  );

  const closeForConnection = useCallback(async (connectionId: string) => {
    // Clear this Connection's tabs from local state synchronously so the
    // strip stops rendering them immediately; the other Connections' tabs
    // stay put rather than being cleared and waiting on `refresh()`.
    //
    // An earlier empty-local fallback (re-fetch the whole tab list over IPC
    // when `tabsRef` is empty) is gone. It existed because a switch could
    // fire before the initial refresh had populated `tabsRef`, and a switch
    // was obliged to leave no tab behind. Nothing switches any more, so
    // nothing is owed that guarantee.
    //
    // The window where `tabsRef` is empty at launch is closed at the callers
    // instead: `requestDisconnect` and `openDeleteConnectionModal` refuse
    // while `loading`, so by the time either confirm can be accepted this
    // snapshot is populated. That gate is what the old fallback should have
    // been — `loading` distinguishes "not loaded yet" from "genuinely no
    // tabs", where an emptiness check conflates them and re-fetches blind.
    const snapshot = tabsRef.current;
    const toClose = snapshot.filter((t) => t.connectionId === connectionId);
    // With the edits the debounce has not flushed yet: that is the source to keep.
    const latest = new Map(openTabsNow().map((t) => [t.id, t]));
    setTabs(snapshot.filter((t) => t.connectionId !== connectionId));
    // A script with code is lost with its tab, so every tab main did close is
    // recorded for ⌘⇧T (W01 §14.8), a failed close not being closed.
    await Promise.all(
      toClose.map((t) =>
        closeInMain(t.id).then(
          () => {
            noteClosed(latest.get(t.id) ?? t);
          },
          (err: unknown) => logFailure('closing a tab', err),
        ),
      ),
    );
    await refresh();
  }, [refresh, noteClosed, openTabsNow, closeInMain]);

  const closeForNamespace: WorkspaceTabsState['closeForNamespace'] = useCallback(
    async ({ connectionId, dbName, collection }) => {
      const matches = tabsRef.current.filter(
        (t) =>
          t.kind === 'collection' &&
          t.connectionId === connectionId &&
          t.dbName === dbName &&
          (collection === undefined || t.collection === collection),
      );
      if (matches.length === 0) return;
      const hasDirty = matches.some(
        (t) => t.kind === 'collection' && t.state.aggregation?.dirty,
      );
      if (hasDirty) {
        const label = collection ? `"${dbName}.${collection}"` : `database "${dbName}"`;
        const proceed = await confirmDestructive({
          title: 'Discard unsaved pipeline changes?',
          body: `Closing the open tab(s) for ${label} discards pipeline edits that have not been saved.`,
          confirmLabel: 'Discard and close',
        });
        if (!proceed) return;
      }
      await Promise.all(
        matches.map((t) =>
          closeInMain(t.id)
            .then(() => forgetScroll(t.id))
            .catch((err) => logFailure('closing a tab', err)),
        ),
      );
      await refresh();
    },
    [refresh, closeInMain],
  );

  const retargetCollection: WorkspaceTabsState['retargetCollection'] = useCallback(
    async ({ connectionId, dbName, collection, newCollection }) => {
      let moved = true;
      try {
        await api.tabs.collectionRenamed({
          connectionId,
          dbName,
          oldCollection: collection,
          newCollection,
        });
      } catch (err) {
        // Best-effort: the navigator's own refresh still shows the new name.
        logFailure('retargeting tabs after a collection rename', err);
        moved = false;
      }
      await refresh();
      return moved;
    },
    [refresh],
  );

  const setActive = useCallback(
    async (id: string) => {
      // Flip in-place synchronously so the UI doesn't keep rendering the
      // prior Focused Tab while the setActive IPC is in flight.
      setTabs((ts) => ts.map((t) => ({ ...t, isActive: t.id === id })));
      await api.tabs.setActive(id);
    },
    [],
  );

  const reorder = useCallback(
    async (orderedIds: string[]) => {
      setTabs((ts) => {
        const byId = new Map(ts.map((t) => [t.id, t]));
        const next: WorkspaceTab[] = [];
        for (const id of orderedIds) {
          const t = byId.get(id);
          if (t) {
            next.push({ ...t, position: next.length });
            byId.delete(id);
          }
        }
        for (const t of byId.values()) next.push({ ...t, position: next.length });
        // `position` above is assigned from `orderedIds` — `TabStrip.tsx`'s
        // `handleDrop` builds that list from raw-position order so a same-
        // group drag can't renumber pinned-first across Connections.
        // But that means `next`'s own array order is raw-position order too,
        // not the pinned-first order every other read of `tabs` promises
        // (`tabs.list()`'s `ORDER BY pinned DESC, position ASC`, and
        // `setPinned`'s matching local sort just below). Re-sort here so the
        // optimistic state matches what the next real load would return —
        // sorting after the loop only reorders this array for rendering, it
        // does not touch the `position` values already written above, so
        // `groupTabsByConnection`'s raw-`position` group order is unaffected.
        return [...next].sort(
          (a, b) => Number(b.pinned) - Number(a.pinned) || a.position - b.position,
        );
      });
      await api.tabs.reorder(orderedIds);
    },
    [],
  );

  const setPinned = useCallback(async (id: string, pinned: boolean) => {
    keepTab(id);
    setTabs((ts) => {
      const updated = ts.map((t) => (t.id === id ? { ...t, pinned } : t));
      return [...updated].sort(
        (a, b) =>
          Number(b.pinned) - Number(a.pinned) || a.position - b.position,
      );
    });
    await api.tabs.setPinned({ id, pinned });
  }, [keepTab]);

  // Edits still in the debounce would otherwise be lost: on unmount (leaving
  // the Workspace), on `pagehide` (a reload, or the window closing while main
  // lives on) and when main quits, which asks through `flushAll`. Unmount
  // flushes rather than only clearing the timer, because a timer left behind
  // would fire after the component (and, in a test, its environment) is gone.
  useEffect(() => {
    const unregister = registerFlusher(flushNow);
    const onPageHide = () => void flushNow();
    window.addEventListener('pagehide', onPageHide);
    return () => {
      unregister();
      window.removeEventListener('pagehide', onPageHide);
      void flushNow();
    };
  }, [flushNow]);

  const applyCollectionPatch = useCallback(
    (id: string, patch: Partial<CollectionTabState>, keep: boolean) => {
      const current = tabsRef.current.find((t) => t.id === id);
      if (!current || current.kind !== 'collection') return;
      if (
        isNoOpPatch(
          current.state as unknown as Record<string, unknown>,
          patch as unknown as Partial<Record<string, unknown>>,
        )
      ) {
        return;
      }

      setTabs((ts) =>
        ts.map((t) =>
          t.id === id && t.kind === 'collection'
            ? { ...t, state: { ...t.state, ...patch } }
            : t,
        ),
      );
      if (keep) keepTab(id);
      const existing = pendingPatches.current.get(id);
      pendingPatches.current.set(id, { ...(existing ?? {}), ...patch });
      scheduleFlush();
    },
    [scheduleFlush, keepTab],
  );

  const patchCollectionState = useCallback(
    (id: string, patch: Partial<CollectionTabState>) => applyCollectionPatch(id, patch, keepsPreview(patch)),
    [applyCollectionPatch],
  );

  const patchCollectionStateWith: WorkspaceTabsState['patchCollectionStateWith'] = useCallback(
    (id, fn) => {
      const current = tabsRef.current.find((t) => t.id === id);
      if (!current || current.kind !== 'collection') return;
      // Same trick as `patchAggregationState`: prefer the pending patch
      // over `tabsRef.current.state` so a burst of synchronous calls
      // each sees the prior merge, not the stale ref. The ref only
      // catches up via the post-render effect, which is too late for
      // intra-tick correctness on nested keys (`columns`,
      // `expandedRows`, `schema`).
      const pending = pendingPatches.current.get(id) ?? {};
      const merged: CollectionTabState = { ...current.state, ...pending };
      const patch = fn(merged);
      if (
        isNoOpPatch(
          merged as unknown as Record<string, unknown>,
          patch as unknown as Partial<Record<string, unknown>>,
        )
      ) {
        return;
      }
      setTabs((ts) =>
        ts.map((t) =>
          t.id === id && t.kind === 'collection'
            ? { ...t, state: { ...t.state, ...patch } }
            : t,
        ),
      );
      if (keepsPreview(patch)) keepTab(id);
      const existing = pendingPatches.current.get(id);
      pendingPatches.current.set(id, { ...(existing ?? {}), ...patch });
      scheduleFlush();
    },
    [scheduleFlush, keepTab],
  );

  const setActiveView: WorkspaceTabsState['setActiveView'] = useCallback(
    (id, view) => {
      patchCollectionState(id, { activeView: view });
    },
    [patchCollectionState],
  );

  const patchAggregationState: WorkspaceTabsState['patchAggregationState'] = useCallback(
    (id, patch) => {
      const current = tabsRef.current.find((t) => t.id === id);
      if (!current || current.kind !== 'collection') return;
      // Read the latest aggregation state, preferring the pending patch over
      // `tabsRef.current` because the ref lags one render behind during a
      // burst of synchronous calls. Without this, a second call in the same
      // tick would compute its merge against stale aggregation state and
      // clobber keys written by the first call.
      const pending = pendingPatches.current.get(id);
      const prev =
        (pending?.aggregation as AggregationTabState | undefined) ??
        current.state.aggregation;
      // When no aggregation state has been opened yet, seed with defaults
      // before merging — otherwise the patch would land alone (without
      // `stages`, `activeStageId`, etc.) and crash the AggregationTab on
      // first render.
      const base: AggregationTabState = prev ?? DEFAULT_AGGREGATION_TAB_STATE;
      // Same-value short-circuit: avoid a re-render + IPC when nothing
      // changed. Only meaningful when we have a real prior state to compare
      // against — a freshly-defaulted base always counts as a real change.
      if (
        prev &&
        isNoOpPatch(
          base as unknown as Record<string, unknown>,
          patch as unknown as Partial<Record<string, unknown>>,
        )
      ) {
        return;
      }
      const merged: AggregationTabState = { ...base, ...patch };
      // A run's output and the Agent mark (set when an Agent seeds the pipeline,
      // cleared by its first Run) are the app's writes; anything else is a pipeline edit.
      applyCollectionPatch(
        id,
        { aggregation: merged },
        Object.keys(patch).some((k) => k !== 'lastRun' && k !== 'agentSeeded'),
      );
    },
    [applyCollectionPatch],
  );

  const patchScriptState: WorkspaceTabsState['patchScriptState'] = useCallback(
    (id, patch) => {
      const current = tabsRef.current.find((t) => t.id === id);
      if (!current || current.kind !== 'script') return;
      if (
        isNoOpPatch(
          current.state as unknown as Record<string, unknown>,
          patch as unknown as Partial<Record<string, unknown>>,
        )
      ) {
        return;
      }
      setTabs((ts) =>
        ts.map((t) =>
          t.id === id && t.kind === 'script'
            ? { ...t, state: { ...t.state, ...patch } }
            : t,
        ),
      );
      const existing = pendingPatches.current.get(id) as
        | Partial<ScriptTabState>
        | undefined;
      pendingPatches.current.set(
        id,
        { ...(existing ?? {}), ...patch } as unknown as Partial<CollectionTabState>,
      );
      scheduleFlush();
    },
    [scheduleFlush],
  );

  const patchServerState: WorkspaceTabsState['patchServerState'] = useCallback(
    (id, patch) => {
      const current = tabsRef.current.find((t) => t.id === id);
      if (!current || current.kind !== 'server') return;
      if (isNoOpPatch(current.state as unknown as Record<string, unknown>, patch as unknown as Partial<Record<string, unknown>>)) return;
      setTabs((ts) => ts.map((t) => (t.id === id && t.kind === 'server' ? { ...t, state: { ...t.state, ...patch } } : t)));
      const existing = pendingPatches.current.get(id) as Partial<ServerTabState> | undefined;
      pendingPatches.current.set(id, { ...(existing ?? {}), ...patch } as unknown as Partial<CollectionTabState>);
      scheduleFlush();
    },
    [scheduleFlush],
  );

  const reopen = useCallback(
    async (entry: ClosedTab) => {
      if (entry.kind === 'script') {
        const tab = await openScript({ connectionId: entry.connectionId, initialState: entry.state });
        if (entry.pinned) await setPinned(tab.id, true);
        return;
      }
      if (entry.kind === 'server') {
        const tab = await openServer({ connectionId: entry.connectionId, section: entry.state.section });
        if (entry.pinned) await setPinned(tab.id, true);
        return;
      }
      const tab = await openCollection({
        connectionId: entry.connectionId,
        dbName: entry.dbName,
        collection: entry.collection,
        reuseExisting: false,
        initialState: entry.state,
      });
      if (entry.pinned) await setPinned(tab.id, true);
    },
    [openScript, openServer, openCollection, setPinned],
  );

  // An entry leaves the list only once its tab is open: a reopen that fails
  // keeps the source for the next try. One at a time per entry, so a double
  // ⌘⇧T or Undo clicked as well cannot open it twice; false when it is
  // already being reopened or already back.
  const reopening = useRef(new Set<ClosedTab>());
  const reopenOne = useCallback(
    async (entry: ClosedTab) => {
      if (reopening.current.has(entry) || !closedList.current.includes(entry)) return false;
      reopening.current.add(entry);
      try {
        await reopen(entry);
        setClosedList(withoutClosed(closedList.current, entry));
        return true;
      } finally {
        reopening.current.delete(entry);
      }
    },
    [reopen, setClosedList],
  );
  useEffect(() => {
    reopenAndForget.current = reopenOne;
  }, [reopenOne]);

  const reopenClosed = useCallback(
    async (isLive: (connectionId: string) => boolean) => {
      // Entries of a Connection that is gone are dropped here; the one taken
      // stays listed until it is open.
      const live = liveClosed(closedList.current, isLive);
      setClosedList(live);
      const entry = live.find((e) => !reopening.current.has(e));
      if (!entry) return false;
      return reopenOne(entry);
    },
    [setClosedList, reopenOne],
  );

  return {
    tabs,
    activeId,
    loading,
    error,
    refresh,
    previewId,
    keepTab,
    openCollection,
    openAggregation,
    openScript,
    openServer,
    close,
    closedCount,
    reopenClosed,
    closeForConnection,
    closeForNamespace,
    retargetCollection,
    setActive,
    setActiveView,
    reorder,
    setPinned,
    patchCollectionState,
    patchCollectionStateWith,
    patchScriptState,
    patchServerState,
    patchAggregationState,
  };
}
