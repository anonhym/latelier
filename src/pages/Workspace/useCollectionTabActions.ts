import React from 'react';
import type {
  AggregationTabState,
  CollectionTab,
  CollectionTabState,
  CollectionView,
  LiveTabState,
  SchemaTabState,
} from '@shared/types';
import { sortFieldPatch } from './builder';
import { CLEAR_FILTER_PATCH, columnResizePatch, livePatch, rowExpandPatch, schemaPatch } from './collectionPatches';
import type { WorkspaceTabsState } from '../../state/workspaceTabs';

export interface CollectionTabActions {
  patchActiveCollection: (patch: Partial<CollectionTabState>) => void;
  patchActiveCollectionWith: (fn: (s: CollectionTabState) => Partial<CollectionTabState>) => void;
  selectActiveView: (view: CollectionView) => void;
  clearActiveFilter: () => void;
  handleColumnResize: (field: string, width: number) => void;
  handleRowExpand: (docId: string, expanded: boolean) => void;
  handleSortField: (field: string) => void;
  patchAggregation: (patch: Partial<AggregationTabState>) => void;
  patchSchema: (patch: Partial<SchemaTabState>) => void;
  patchLive: (patch: Partial<LiveTabState>) => void;
  runActiveCollection: (override?: Partial<CollectionTabState>) => void;
  cancelActiveCollection: () => void;
}

export function useCollectionTabActions(deps: {
  activeCollectionRef: React.RefObject<CollectionTab | null>;
  tabs: WorkspaceTabsState;
  run: (override?: Partial<CollectionTabState>, target?: undefined, onFound?: () => void) => Promise<void>;
  cancel: () => void;
  /** A query the user ran themselves returned: not an automatic run, nor a page change. */
  onUserRun?: () => void;
}): CollectionTabActions {
  const { activeCollectionRef, tabs, run, cancel, onUserRun } = deps;

  const patchActiveCollection = React.useCallback(
    (patch: Partial<CollectionTabState>) => {
      const a = activeCollectionRef.current;
      if (a) tabs.patchCollectionState(a.id, patch);
    },
    [activeCollectionRef, tabs.patchCollectionState],
  );
  const selectActiveView = React.useCallback(
    (view: CollectionView) => {
      const a = activeCollectionRef.current;
      if (a) tabs.setActiveView(a.id, view);
    },
    [activeCollectionRef, tabs.setActiveView],
  );
  // Runs as well: the pane offering this describes the last run, so clearing
  // the text alone would leave it saying the collection is empty.
  const clearActiveFilter = React.useCallback(() => {
    const a = activeCollectionRef.current;
    if (!a) return;
    tabs.patchCollectionState(a.id, CLEAR_FILTER_PATCH);
    void run(CLEAR_FILTER_PATCH, undefined, onUserRun);
  }, [activeCollectionRef, tabs.patchCollectionState, run, onUserRun]);
  // These three use the functional-updater variant so the merge runs against the latest pending patch, not a stale ref snapshot.
  const handleColumnResize = React.useCallback(
    (field: string, width: number) => {
      const a = activeCollectionRef.current;
      if (!a) return;
      tabs.patchCollectionStateWith(a.id, (prev) => columnResizePatch(prev, field, width));
    },
    [activeCollectionRef, tabs.patchCollectionStateWith],
  );
  const handleRowExpand = React.useCallback(
    (docId: string, expanded: boolean) => {
      const a = activeCollectionRef.current;
      if (!a) return;
      tabs.patchCollectionStateWith(a.id, (prev) => rowExpandPatch(prev, docId, expanded));
    },
    [activeCollectionRef, tabs.patchCollectionStateWith],
  );
  const handleSortField = React.useCallback(
    (field: string) => {
      const a = activeCollectionRef.current;
      if (!a) return;
      const patch = sortFieldPatch(a.state, field);
      tabs.patchCollectionState(a.id, patch);
      void run(patch, undefined, onUserRun);
    },
    [activeCollectionRef, tabs.patchCollectionState, run, onUserRun],
  );
  const patchAggregation = React.useCallback(
    (patch: Partial<AggregationTabState>) => {
      const a = activeCollectionRef.current;
      if (!a) return;
      // The pipeline's first Run is the user's, so an Agent's pipeline is theirs from here on.
      // A patch with a mark of its own is an Undo putting a pipeline back with its last run, not a Run.
      const firstRun = patch.lastRun !== undefined && !('agentSeeded' in patch) && a.state.aggregation?.agentSeeded === true;
      tabs.patchAggregationState(a.id, firstRun ? { ...patch, agentSeeded: undefined } : patch);
    },
    [activeCollectionRef, tabs.patchAggregationState],
  );
  const patchSchema = React.useCallback(
    (patch: Partial<SchemaTabState>, tabId?: string) => {
      const id = tabId ?? activeCollectionRef.current?.id;
      if (!id) return;
      tabs.patchCollectionStateWith(id, (prev) => schemaPatch(prev, patch));
    },
    [activeCollectionRef, tabs.patchCollectionStateWith],
  );
  const patchLive = React.useCallback(
    (patch: Partial<LiveTabState>) => {
      const a = activeCollectionRef.current;
      if (a) tabs.patchCollectionStateWith(a.id, (prev) => livePatch(prev, patch));
    },
    [activeCollectionRef, tabs.patchCollectionStateWith],
  );
  const patchActiveCollectionWith = React.useCallback(
    (fn: (s: CollectionTabState) => Partial<CollectionTabState>) => {
      const a = activeCollectionRef.current;
      if (a) tabs.patchCollectionStateWith(a.id, fn);
    },
    [activeCollectionRef, tabs.patchCollectionStateWith],
  );
  const runActiveCollection = React.useCallback(
    (override?: Partial<CollectionTabState>) => {
      const keys = Object.keys(override ?? {});
      const paging = keys.length > 0 && keys.every((k) => k === 'page' || k === 'pageSize');
      void run(override, undefined, paging ? undefined : onUserRun);
    },
    [run, onUserRun],
  );
  const cancelActiveCollection = React.useCallback(() => {
    cancel();
  }, [cancel]);

  return {
    patchActiveCollection,
    patchActiveCollectionWith,
    selectActiveView,
    clearActiveFilter,
    handleColumnResize,
    handleRowExpand,
    handleSortField,
    patchAggregation,
    patchSchema,
    patchLive,
    runActiveCollection,
    cancelActiveCollection,
  };
}
