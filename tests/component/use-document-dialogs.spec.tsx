import React from 'react';
// Direct coverage for `useDocumentDialogs` (R4).
//
// `workspace-delete-modes.spec.tsx` carves out T1.4/T1.5 because result-row
// selection is not reachable from a full-page mount in jsdom, so nothing at
// the component layer ever observes `deleteSelected` being reset. That gap is
// real: deleting `setDeleteSelected(null)` from `closeDeleteDialogs` survives
// the whole unit+component suite. R4 turned this state into a hook, which is
// exactly what makes it reachable — pin it here instead.
//
// The identity assertions pin the dependency arrays. The callbacks depend on
// the stable `run`, not the fresh `{ run, isLoading }` literal `useQueryRunner`
// returns each render; re-introducing the object dependency has no behavioral
// tell, so a two-render identity check is the only thing that catches it.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act } from '@testing-library/react';
import { notifications } from '@mantine/notifications';
import { fireEvent, render, renderHook, screen, waitFor } from '../helpers/render';
import { installAtelierMock, uninstallAtelierMock } from '../helpers/atelierMock';
import { targetOf, useDocumentDialogs, type DocTarget } from '../../src/pages/Workspace/useDocumentDialogs';
import { DeleteConfirm } from '../../src/pages/Workspace/DeleteConfirm';
import { UpdateConfirm } from '../../src/pages/Workspace/UpdateConfirm';
import { invalidateSampleSchemaCache } from '../../src/features/fieldSuggestions/sources/sampleSchemaSource';
import { clearUndoStore, latestUndo, recordUndo, type UndoTarget } from '../../src/pages/Workspace/undoStore';
import type { CollectionTab } from '@shared/types';
import type {
  RunnerTarget,
  UseQueryRunnerResult,
} from '../../src/pages/Workspace/useQueryRunner';

// Mocked at the exact module the hook imports; a barrel mock would not
// intercept a direct import. The rest stays real because the dialogs mounted
// below reach the suggestion sources through their barrel.
vi.mock('../../src/features/fieldSuggestions/sources/sampleSchemaSource', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/features/fieldSuggestions/sources/sampleSchemaSource')>()),
  invalidateSampleSchemaCache: vi.fn(),
}));

const DOC = { _id: '1', sku: 'widget' };

const NOW = '2026-08-01T12:00:00.000Z';

/** What the default `tab()` writes to: `shop.orders`, open in tab `t1`. */
const T1_TARGET: DocTarget = { tabId: 't1', connectionId: 'c1', dbName: 'shop', collection: 'orders' };

/** Minimal, fully-typed `CollectionTab` — only the fields `targetOf` reads matter. */
function tab(overrides: Partial<CollectionTab> = {}): CollectionTab {
  return {
    id: 't1',
    kind: 'collection',
    connectionId: 'c1',
    dbName: 'shop',
    collection: 'orders',
    position: 0,
    isActive: true,
    openedAt: NOW,
    pinned: false,
    state: { view: 'Tree', builder: { projection: [], sort: '', limit: '' }, queryRaw: '{}', page: 0, pageSize: 50, activeBuilderTab: 'Builder' },
    ...overrides,
  };
}

function runnerTargetOf(t: CollectionTab): RunnerTarget {
  return {
    id: t.id,
    connectionId: t.connectionId,
    dbName: t.dbName,
    collection: t.collection,
    state: t.state,
  };
}

/** The same lookup `Workspace.tsx` does against its live tab list. */
function namespaceTargetsIn(openTabs: CollectionTab[], ns: UndoTarget): RunnerTarget[] {
  return openTabs
    .filter((t) => t.connectionId === ns.connectionId && t.dbName === ns.dbName && t.collection === ns.collection)
    .map(runnerTargetOf);
}

/**
 * Stands in for `useQueryRunner`, faithfully including the part that caused
 * the defect: a fresh result object on every render over a stable `run`.
 *
 * `openTabs` is the live tab list `resolveRunnerTarget` reads — the same
 * lookup `Workspace.tsx` does against `tabsRef`. It is mutable so a test can
 * close a tab (⌘W) or edit a tab's query state while a drawer is open, which
 * is the whole point of resolving at completion time instead of pinning a
 * `RunnerTarget` when the drawer opened.
 */
function mountDialogs(
  run: (
    override?: Partial<CollectionTab['state']>,
    target?: RunnerTarget,
  ) => Promise<void> = () => Promise.resolve(),
  activeTabId: string | null = 't1',
  initialTab: CollectionTab | null = null,
  openTabs: CollectionTab[] = initialTab ? [initialTab] : [],
) {
  const activeCollectionRef = { current: initialTab } as React.RefObject<CollectionTab | null>;
  const tabs = { current: openTabs };
  const resolveRunnerTarget = (tabId: string): RunnerTarget | null => {
    const t = tabs.current.find((x) => x.id === tabId);
    return t ? runnerTargetOf(t) : null;
  };
  const resolveNamespaceTargets = (ns: UndoTarget) => namespaceTargetsIn(tabs.current, ns);
  let renders = 0;
  const view = renderHook(
    (props: { activeTabId: string | null }) => {
      renders += 1;
      const queryRunner: UseQueryRunnerResult = { run, cancel: () => {}, isLoading: false, isRunning: () => false };
      return useDocumentDialogs({
        activeCollectionRef,
        queryRunner,
        activeTabId: props.activeTabId,
        resolveRunnerTarget,
        resolveNamespaceTargets,
        readOnly: false,
        isView: false,
      });
    },
    { initialProps: { activeTabId } },
  );
  return { ...view, renderCount: () => renders, activeCollectionRef, tabs };
}

describe('useDocumentDialogs', () => {
  // Focus still on the written tab: the open state is that write's own, so it
  // all clears, including the flag a dialog left behind after DialogStack hid
  // it (its filter went invalid mid-flight).
  it('handleDeleted clears all three delete atoms and re-runs the query when focus is on the written tab', async () => {
    const run = vi.fn(() => Promise.resolve());
    const { result } = mountDialogs(run, 't1', tab());

    act(() => {
      result.current.setDeleteDoc(DOC);
      result.current.setDeleteSelected([DOC]);
    });
    expect(result.current.deleteDoc).toEqual(DOC);
    expect(result.current.deleteSelected).toEqual([DOC]);

    act(() => result.current.handleDeleted(undefined, 'Document deleted', T1_TARGET));

    expect(result.current.deleteDoc).toBeNull();
    expect(result.current.deleteAllOpen).toBe(false);
    expect(result.current.deleteSelected).toBeNull();
    expect(run).toHaveBeenCalledExactlyOnceWith(undefined, expect.objectContaining({ id: 't1' }));
  });

  // Focus moved: the tab switch already closed the write's own dialog, so what
  // is open now was opened on the other tab since and is not this write's.
  it('handleDeleted re-runs the written tab but leaves the delete dialogs alone when focus has moved', async () => {
    const run = vi.fn(() => Promise.resolve());
    const t1 = tab();
    const t2 = tab({ id: 't2', collection: 'users' });
    const { result } = mountDialogs(run, 't2', t2, [t1, t2]);

    act(() => {
      result.current.setDeleteDoc(DOC);
      result.current.setDeleteSelected([DOC]);
    });

    act(() => result.current.handleDeleted(undefined, 'Document deleted', T1_TARGET));

    expect(result.current.deleteDoc).toEqual(DOC);
    expect(result.current.deleteSelected).toEqual([DOC]);
    expect(run).toHaveBeenCalledExactlyOnceWith(undefined, expect.objectContaining({ id: 't1' }));
  });

  it('closeDeleteDialogs clears the same three atoms without re-running', () => {
    const run = vi.fn(() => Promise.resolve());
    const { result } = mountDialogs(run);

    act(() => {
      result.current.setDeleteDoc(DOC);
      result.current.setDeleteSelected([DOC]);
    });
    act(() => result.current.closeDeleteDialogs());

    expect(result.current.deleteDoc).toBeNull();
    expect(result.current.deleteAllOpen).toBe(false);
    expect(result.current.deleteSelected).toBeNull();
    expect(run).not.toHaveBeenCalled();
  });

  // a delete confirm is opened against one Focused Tab's collection,
  // but reads that collection live at render. Any route that moves the
  // Focused Tab elsewhere (⌘1..9, ⌘W, ⌘⌥Arrow, the command palette's
  // `tab.open:<db>:<coll>`) retargets the still-open confirm instead of
  // closing it, so a click on Delete lands on the newly focused collection.
  // All of those routes funnel through the same `activeTabId` change, so
  // closing here — instead of guarding each shortcut — covers every one.
  it('closes every delete dialog when the Focused Tab changes, without re-running', () => {
    const run = vi.fn(() => Promise.resolve());
    const { result, rerender } = mountDialogs(run, 't1');

    act(() => {
      result.current.setDeleteDoc(DOC);
      result.current.setDeleteSelected([DOC]);
    });
    expect(result.current.deleteDoc).toEqual(DOC);
    expect(result.current.deleteSelected).toEqual([DOC]);

    rerender({ activeTabId: 't2' });

    expect(result.current.deleteDoc).toBeNull();
    expect(result.current.deleteAllOpen).toBe(false);
    expect(result.current.deleteSelected).toBeNull();
    expect(run).not.toHaveBeenCalled();
  });

  // Update-all mirrors delete-all's atom (`useDocumentDialogs` reads its
  // target the same way DeleteConfirm does — live off the Focused Tab), so it
  // gets the same three behaviors: opened/closed via its own toggle,
  // re-running on completion, and closing (not surviving) a tab switch.
  it('handleUpdatedAll closes update-all and re-runs the query when focus is on the written tab', () => {
    const run = vi.fn(() => Promise.resolve());
    const { result } = mountDialogs(run, 't1', tab());

    act(() => result.current.openUpdateAllModal());
    expect(result.current.updateAllOpen).toBe(true);

    act(() => result.current.handleUpdatedAll(undefined, '2 matched, 2 modified', T1_TARGET));

    expect(result.current.updateAllOpen).toBe(false);
    expect(run).toHaveBeenCalledExactlyOnceWith(undefined, expect.objectContaining({ id: 't1' }));
  });

  it('handleUpdatedAll re-runs the written tab but leaves update-all alone when focus has moved', () => {
    const run = vi.fn(() => Promise.resolve());
    const t1 = tab();
    const t2 = tab({ id: 't2', collection: 'users' });
    const { result } = mountDialogs(run, 't2', t2, [t1, t2]);

    act(() => result.current.openUpdateAllModal());

    act(() => result.current.handleUpdatedAll(undefined, '2 matched, 2 modified', T1_TARGET));

    expect(result.current.updateAllOpen).toBe(true);
    expect(run).toHaveBeenCalledExactlyOnceWith(undefined, expect.objectContaining({ id: 't1' }));
  });

  it('closeUpdateAllModal closes update-all without re-running', () => {
    const run = vi.fn(() => Promise.resolve());
    const { result } = mountDialogs(run, 't1', tab());

    act(() => result.current.openUpdateAllModal());
    act(() => result.current.closeUpdateAllModal());

    expect(result.current.updateAllOpen).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });

  it('openUpdateAllModal is a no-op when there is no active collection', () => {
    const { result } = mountDialogs(undefined, 't1', null);

    act(() => result.current.openUpdateAllModal());

    expect(result.current.updateAllOpen).toBe(false);
  });

  it('closes update-all when the Focused Tab changes, without re-running', () => {
    const run = vi.fn(() => Promise.resolve());
    const { result, rerender } = mountDialogs(run, 't1', tab());

    act(() => result.current.openUpdateAllModal());
    expect(result.current.updateAllOpen).toBe(true);

    rerender({ activeTabId: 't2' });

    expect(result.current.updateAllOpen).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });

  it('handleInserted closes the drawer, drops the duplicate payload and re-runs', () => {
    const run = vi.fn(() => Promise.resolve());
    const { result } = mountDialogs(run, 't1', tab());

    act(() => result.current.openDuplicate(DOC));
    expect(result.current.inserting).not.toBeNull();
    expect(result.current.inserting?.duplicateDocJson).toContain('widget');
    expect(result.current.inserting?.duplicateDocJson).not.toContain('_id');

    act(() => result.current.handleInserted());

    expect(result.current.inserting).toBeNull();
    expect(run).toHaveBeenCalledTimes(1);
  });

  // The Document Editor's edit and insert modes both carry the same
  // live-target hazard `DeleteConfirm` had before its own fix, but closing
  // them on a tab change would silently discard unsaved input. ADR-001's
  // remedy is to pin the target captured at open time instead, so these two
  // assert the pin survives a tab change rather than asserting a close.
  it('openEdit pins the target captured at open time; a later activeTabId change does not retarget or discard the draft', () => {
    const { result, rerender, activeCollectionRef } = mountDialogs(undefined, 't1', tab());

    act(() => result.current.openEdit(DOC));
    expect(result.current.editing).toEqual({
      doc: DOC,
      target: { tabId: 't1', connectionId: 'c1', dbName: 'shop', collection: 'orders' },
    });

    // Simulate the Focused Tab moving to a different collection — the ref
    // updates the way `useLatest(activeCollection)` would, and the hook
    // re-renders with a new `activeTabId`.
    activeCollectionRef.current = tab({ id: 't2', collection: 'users' });
    rerender({ activeTabId: 't2' });

    expect(result.current.editing).toEqual({
      doc: DOC,
      target: { tabId: 't1', connectionId: 'c1', dbName: 'shop', collection: 'orders' },
    });
  });

  it('openEdit carries the result the document was opened from, for the editor\'s previous and next', () => {
    const docs = [DOC, { _id: '2', sku: 'gadget' }];
    const { result, activeCollectionRef } = mountDialogs(undefined, 't1', tab());
    activeCollectionRef.current = tab({ state: { ...tab().state, lastRun: { documents: docs } as never } });

    act(() => result.current.openEdit(DOC));

    expect(result.current.editing?.siblings).toBe(docs);
  });

  it('openInsertModal pins the target captured at open time; a later activeTabId change does not retarget the draft', () => {
    const { result, rerender, activeCollectionRef } = mountDialogs(undefined, 't1', tab());

    act(() => result.current.openInsertModal());
    expect(result.current.inserting).toEqual({
      target: { tabId: 't1', connectionId: 'c1', dbName: 'shop', collection: 'orders' },
      duplicateDocJson: null,
    });

    activeCollectionRef.current = tab({ id: 't2', collection: 'users' });
    rerender({ activeTabId: 't2' });

    expect(result.current.inserting).toEqual({
      target: { tabId: 't1', connectionId: 'c1', dbName: 'shop', collection: 'orders' },
      duplicateDocJson: null,
    });
  });

  // Consequence (1) of ADR-001: the `activeCollection &&` guard drops out of
  // both drawer render sites, so a drawer opened on a collection tab must
  // survive a switch to a tab with no active collection (e.g. a Script tab,
  // where `activeCollectionRef.current` goes to `null`) instead of losing
  // its state the way it would if the drawer were still gated on
  // `activeCollection`.
  it('editing survives a tab change to a tab with no active collection', () => {
    const { result, rerender, activeCollectionRef } = mountDialogs(undefined, 't1', tab());

    act(() => result.current.openEdit(DOC));
    expect(result.current.editing).not.toBeNull();

    activeCollectionRef.current = null; // e.g. focus moved to a Script tab
    rerender({ activeTabId: 't2' });

    expect(result.current.editing).toEqual({
      doc: DOC,
      target: { tabId: 't1', connectionId: 'c1', dbName: 'shop', collection: 'orders' },
    });
  });

  it('openEdit and openInsertModal are no-ops when there is no active collection', () => {
    const { result } = mountDialogs(undefined, 't1', null);

    act(() => result.current.openEdit(DOC));
    expect(result.current.editing).toBeNull();

    act(() => result.current.openInsertModal());
    expect(result.current.inserting).toBeNull();
  });

  // The other half of ADR-001's pin. An earlier fix addressed *where the write lands* and
  // left the *refresh* reading the runner's live `active`, so a save on a
  // drawer pinned to t1 while t2 is focused re-queried t2 and left t1 — the
  // tab whose documents just changed — showing pre-write data.
  //
  // These assert the argument `run` receives, not that it was called: the
  // bug's whole tell is *which* tab is refreshed, and a call-count assertion
  // is green either way.
  describe('the post-write refresh follows the pinned tab, not the Focused Tab', () => {
    const t1 = tab();
    const t2 = tab({ id: 't2', collection: 'users' });

    function openOnT1AndFocusT2(
      run: (override?: Partial<CollectionTab['state']>, target?: RunnerTarget) => Promise<void>,
      open: 'edit' | 'insert',
    ) {
      const view = mountDialogs(run, 't1', t1, [t1, t2]);
      act(() =>
        open === 'edit' ? view.result.current.openEdit(DOC) : view.result.current.openInsertModal(),
      );
      view.activeCollectionRef.current = t2;
      view.rerender({ activeTabId: 't2' });
      return view;
    }

    it('handleDocSaved re-runs the pinned tab', () => {
      const run = vi.fn(() => Promise.resolve());
      const { result } = openOnT1AndFocusT2(run, 'edit');

      act(() => result.current.handleDocSaved());

      expect(run).toHaveBeenCalledWith(undefined, expect.objectContaining({ id: 't1' }));
    });

    it('handleInserted re-runs the pinned tab', () => {
      const run = vi.fn(() => Promise.resolve());
      const { result } = openOnT1AndFocusT2(run, 'insert');

      act(() => result.current.handleInserted());

      expect(run).toHaveBeenCalledWith(undefined, expect.objectContaining({ id: 't1' }));
    });

    // Fires with the drawer still open, so it is the instance most likely to
    // be left on the old code path.
    it('handlePartialInsert re-runs the pinned tab', () => {
      const run = vi.fn(() => Promise.resolve());
      const { result } = openOnT1AndFocusT2(run, 'insert');

      act(() => result.current.handlePartialInsert());

      expect(run).toHaveBeenCalledWith(undefined, expect.objectContaining({ id: 't1' }));
    });

    // Resolved at completion time, not snapshotted at open time: t1's filter
    // can change (another surface patching its state) while the drawer is
    // open, and the refresh must use the current one or it re-runs a query
    // the tab no longer shows.
    it('resolves the pinned tab state live rather than snapshotting it at open time', () => {
      const run = vi.fn(() => Promise.resolve());
      const { result, tabs } = openOnT1AndFocusT2(run, 'edit');

      tabs.current = [
        { ...t1, state: { ...t1.state, queryRaw: '{"sku":"widget"}' } },
        t2,
      ];
      act(() => result.current.handleDocSaved());

      expect(run).toHaveBeenCalledWith(
        undefined,
        expect.objectContaining({
          id: 't1',
          state: expect.objectContaining({ queryRaw: '{"sku":"widget"}' }),
        }),
      );
    });

    // ⌘W on the source tab with the drawer still open. The write already
    // succeeded; there is no tab left to refresh, and falling back to the
    // Focused Tab would re-run an unrelated query.
    it('does not run at all when the pinned tab has been closed', () => {
      const run = vi.fn(() => Promise.resolve());
      const { result, tabs } = openOnT1AndFocusT2(run, 'edit');

      tabs.current = [t2];
      act(() => result.current.handleDocSaved());

      expect(run).not.toHaveBeenCalled();
      expect(result.current.editing).toBeNull();
    });
  });

  it('the query-running callbacks keep their identity across an unrelated re-render', () => {
    const { result, rerender, renderCount } = mountDialogs();
    const before = {
      handleInserted: result.current.handleInserted,
      handlePartialInsert: result.current.handlePartialInsert,
      handleDocSaved: result.current.handleDocSaved,
      handleDeleted: result.current.handleDeleted,
    };

    // Same activeTabId as mountDialogs' default — an "unrelated" re-render,
    // not a tab change, so the close-on-tab-change effect must not fire.
    rerender({ activeTabId: 't1' });
    expect(renderCount()).toBeGreaterThan(1);

    expect(result.current.handleInserted).toBe(before.handleInserted);
    expect(result.current.handlePartialInsert).toBe(before.handlePartialInsert);
    expect(result.current.handleDocSaved).toBe(before.handleDocSaved);
    expect(result.current.handleDeleted).toBe(before.handleDeleted);
  });

  describe('Undo toast', () => {
    afterEach(() => {
      notifications.clean();
      uninstallAtelierMock();
    });

    it('a Reversible delete offers Undo that re-runs the tab it came from, even after focus moved', async () => {
      const undo = vi.fn(async () => ({ restored: 1, skipped: 0 }));
      installAtelierMock({ audit: { undo } });
      const run = vi.fn(() => Promise.resolve());
      const t1 = tab();
      const t2 = tab({ id: 't2', collection: 'users' });
      const { result, activeCollectionRef } = mountDialogs(run, 't1', t1, [t1, t2]);

      act(() => result.current.handleDeleted('a1', 'Document deleted', targetOf(t1)));
      activeCollectionRef.current = t2;
      fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));

      await waitFor(() => expect(run).toHaveBeenCalledTimes(2));
      expect(undo).toHaveBeenCalledWith({ entryId: 'a1' });
      expect(run).toHaveBeenLastCalledWith(undefined, runnerTargetOf(t1));
    });

    // ⌘W on the written tab while the request was in flight. There is no tab
    // left to re-run, but the write landed and Undo still restores it.
    it('a Reversible delete still offers Undo when the written tab has since closed, without running another tab', async () => {
      const undo = vi.fn(async () => ({ restored: 1, skipped: 0 }));
      installAtelierMock({ audit: { undo } });
      const run = vi.fn(() => Promise.resolve());
      const t1 = tab();
      const { result } = mountDialogs(run, 't1', t1, []);

      act(() => result.current.handleDeleted('a1', 'Document deleted', targetOf(t1)));
      fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));

      await waitFor(() => expect(undo).toHaveBeenCalledWith({ entryId: 'a1' }));
      expect(run).not.toHaveBeenCalled();
    });

    it('a delete-all over the undo ceiling still shows the deleted-count toast, with no Undo button', async () => {
      const t1 = tab();
      const { result } = mountDialogs(() => Promise.resolve(), 't1', t1);

      act(() => result.current.handleDeleted(undefined, '1,001 documents deleted', targetOf(t1)));

      await waitFor(() => expect(screen.getByText('1,001 documents deleted')).toBeTruthy());
      expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    });

    it('a Reversible edit offers Undo that re-runs the pinned tab', async () => {
      installAtelierMock({ audit: { undo: async () => ({ restored: 1, skipped: 0 }) } });
      const run = vi.fn(() => Promise.resolve());
      const t1 = tab();
      const { result } = mountDialogs(run, 't1', t1);
      act(() => result.current.openEdit(DOC));

      act(() => result.current.handleDocSaved('a2'));
      expect(await screen.findByText('Document updated')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Undo' }));

      await waitFor(() => expect(run).toHaveBeenCalledTimes(2));
      expect(run).toHaveBeenLastCalledWith(undefined, runnerTargetOf(t1));
    });

    it('a Reversible update-all offers Undo that re-runs the tab it came from, even after focus moved', async () => {
      const undo = vi.fn(async () => ({ restored: 2, skipped: 0 }));
      installAtelierMock({ audit: { undo } });
      const run = vi.fn(() => Promise.resolve());
      const t1 = tab();
      const t2 = tab({ id: 't2', collection: 'users' });
      const { result, activeCollectionRef } = mountDialogs(run, 't1', t1, [t1, t2]);

      act(() => result.current.handleUpdatedAll('a3', '2 matched, 2 modified', targetOf(t1)));
      activeCollectionRef.current = t2;
      fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));

      await waitFor(() => expect(run).toHaveBeenCalledTimes(2));
      expect(undo).toHaveBeenCalledWith({ entryId: 'a3' });
      expect(run).toHaveBeenLastCalledWith(undefined, runnerTargetOf(t1));
    });

    it('an update-all with no Reversible entry still shows the matched/modified count, with no Undo button', async () => {
      const t1 = tab();
      const { result } = mountDialogs(() => Promise.resolve(), 't1', t1);

      act(() => result.current.handleUpdatedAll(undefined, '5 matched, 5 modified', targetOf(t1)));

      await waitFor(() => expect(screen.getByText('5 matched, 5 modified')).toBeTruthy());
      expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    });
  });

  // ⌘Z and `Undo last change` act on the collection's newest undo, so a newer
  // write that recorded none must drop it: otherwise ⌘Z would reverse an
  // older write than the last change.
  describe('a write with nothing to undo drops the collection’s newest undo', () => {
    const older = { auditId: 'older', label: 'Undo: field updated', onUndone: () => {} };
    afterEach(() => {
      notifications.clean();
      act(() => clearUndoStore());
    });

    it.each([
      ['a delete-all over the capture ceiling', (r: ReturnType<typeof mountDialogs>['result']) => r.current.handleDeleted(undefined, '1,001 documents deleted', T1_TARGET)],
      ['an update-all over the capture ceiling', (r: ReturnType<typeof mountDialogs>['result']) => r.current.handleUpdatedAll(undefined, '5 matched, 5 modified', T1_TARGET)],
      ['an insert', (r: ReturnType<typeof mountDialogs>['result']) => { r.current.openInsertModal(); }, 'handleInserted'],
      ['a partial insert', (r: ReturnType<typeof mountDialogs>['result']) => { r.current.openInsertModal(); }, 'handlePartialInsert'],
      ['an edit saved as a new document', (r: ReturnType<typeof mountDialogs>['result']) => { r.current.openEdit(DOC); }, 'handleDocSaved'],
    ] as const)('after %s', (_name, write, complete?: 'handleInserted' | 'handlePartialInsert' | 'handleDocSaved') => {
      const t1 = tab();
      const { result } = mountDialogs(() => Promise.resolve(), 't1', t1);
      act(() => recordUndo(T1_TARGET, older));
      act(() => write(result));
      if (complete) act(() => result.current[complete]());
      expect(latestUndo(T1_TARGET)).toBeUndefined();
    });

    // The connection dropped before the server answered: nothing says whether
    // the write landed, so the dialog or draft stays for another try.
    it('after a write that may have landed, re-running the written tab and closing nothing', () => {
      const run = vi.fn(() => Promise.resolve());
      const t1 = tab();
      const t2 = tab({ id: 't2', collection: 'users' });
      const { result } = mountDialogs(run, 't1', t1, [t1, t2]);
      act(() => recordUndo(T1_TARGET, older));
      act(() => {
        result.current.openEdit(DOC);
        result.current.setDeleteDoc(DOC);
        result.current.openUpdateAllModal();
      });
      vi.mocked(invalidateSampleSchemaCache).mockClear();
      const before = result.current.writeVersion;

      act(() => result.current.handleMaybeWritten(T1_TARGET));

      expect(latestUndo(T1_TARGET)).toBeUndefined();
      expect(run).toHaveBeenCalledExactlyOnceWith(undefined, expect.objectContaining({ id: 't1' }));
      expect(invalidateSampleSchemaCache).toHaveBeenCalledWith('c1', 'shop', 'orders');
      expect(result.current.writeVersion).toBe(before + 1);
      expect(result.current.editing).not.toBeNull();
      expect(result.current.deleteDoc).toEqual(DOC);
      expect(result.current.updateAllOpen).toBe(true);
    });

    it('but leaves another collection’s alone', () => {
      const users = { ...T1_TARGET, collection: 'users' };
      const { result } = mountDialogs(() => Promise.resolve(), 't1', tab());
      act(() => recordUndo(users, older));
      act(() => result.current.handleDeleted(undefined, '1,001 documents deleted', T1_TARGET));
      expect(latestUndo(users)).toBe(older);
    });
  });

  // The undo store is keyed by collection, so ⌘Z can run in any tab on it:
  // every open tab on that collection shows the reverted documents, whether
  // or not the tab that wrote is still open.
  describe('an undo refreshes every open tab on the collection', () => {
    afterEach(() => {
      notifications.clean();
      uninstallAtelierMock();
      act(() => clearUndoStore());
    });

    it('both tabs on it while the writing tab is open, and no tab on another collection', async () => {
      installAtelierMock({ audit: { undo: async () => ({ restored: 1, skipped: 0 }) } });
      const run = vi.fn(() => Promise.resolve());
      const t1 = tab();
      const t3 = tab({ id: 't3' });
      const other = tab({ id: 't2', collection: 'users' });
      const { result } = mountDialogs(run, 't1', t1, [t1, other, t3]);
      act(() => result.current.handleDeleted('a1', 'Document deleted', targetOf(t1)));
      run.mockClear();
      fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
      await waitFor(() => expect(run).toHaveBeenCalledTimes(2));
      expect(run).toHaveBeenCalledWith(undefined, runnerTargetOf(t1));
      expect(run).toHaveBeenCalledWith(undefined, runnerTargetOf(t3));
    });

    it('both tabs when the undo is run from the second tab, with the writing tab no longer focused', async () => {
      installAtelierMock({ audit: { undo: async () => ({ restored: 1, skipped: 0 }) } });
      const run = vi.fn(() => Promise.resolve());
      const t1 = tab();
      const t3 = tab({ id: 't3' });
      const { result } = mountDialogs(run, 't3', t3, [t1, t3]);
      act(() => result.current.handleDeleted('a1', 'Document deleted', targetOf(t1)));
      run.mockClear();
      fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
      await waitFor(() => expect(run).toHaveBeenCalledTimes(2));
      expect(run).toHaveBeenCalledWith(undefined, runnerTargetOf(t1));
      expect(run).toHaveBeenCalledWith(undefined, runnerTargetOf(t3));
    });

    it('the remaining tab once the writing tab has closed', async () => {
      installAtelierMock({ audit: { undo: async () => ({ restored: 1, skipped: 0 }) } });
      const run = vi.fn(() => Promise.resolve());
      const t1 = tab();
      const t3 = tab({ id: 't3' });
      const { result, tabs } = mountDialogs(run, 't1', t1, [t1, t3]);
      act(() => result.current.handleUpdatedAll('a2', '1 matched, 1 modified', targetOf(t1)));
      tabs.current = [t3];
      run.mockClear();
      fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
      await waitFor(() => expect(run).toHaveBeenCalledExactlyOnceWith(undefined, runnerTargetOf(t3)));
    });
  });

  // The field-suggestion sample is cached per collection for five minutes, so
  // a write that lands must drop it or the Update drawer's type warning and
  // the builder's field suggestions keep describing the pre-write documents.
  describe('drops the field-suggestion sample after a write', () => {
    const t1 = tab();
    const t2 = tab({ id: 't2', collection: 'users' });
    const invalidate = vi.mocked(invalidateSampleSchemaCache);

    beforeEach(() => invalidate.mockClear());
    afterEach(() => {
      notifications.clean();
      uninstallAtelierMock();
    });

    it('after an insert', () => {
      const { result } = mountDialogs(undefined, 't1', t1);
      act(() => result.current.openInsertModal());

      act(() => result.current.handleInserted());

      expect(invalidate).toHaveBeenCalledExactlyOnceWith('c1', 'shop', 'orders');
    });

    it('after a partial insert, with the drawer still open', () => {
      const { result } = mountDialogs(undefined, 't1', t1);
      act(() => result.current.openInsertModal());

      act(() => result.current.handlePartialInsert());

      expect(invalidate).toHaveBeenCalledExactlyOnceWith('c1', 'shop', 'orders');
    });

    it('after a document save', () => {
      const { result } = mountDialogs(undefined, 't1', t1);
      act(() => result.current.openEdit(DOC));

      act(() => result.current.handleDocSaved());

      expect(invalidate).toHaveBeenCalledExactlyOnceWith('c1', 'shop', 'orders');
    });

    // The drawer pins its collection; the sample to drop is that one's, not
    // the Focused Tab's.
    it('for the drawer\'s pinned collection when focus has moved to another tab', () => {
      const { result, rerender, activeCollectionRef } = mountDialogs(undefined, 't1', t1, [t1, t2]);
      act(() => result.current.openEdit(DOC));
      activeCollectionRef.current = t2;
      rerender({ activeTabId: 't2' });

      act(() => result.current.handleDocSaved());

      expect(invalidate).toHaveBeenCalledExactlyOnceWith('c1', 'shop', 'orders');
    });

    // The write landed even though there is no tab left to re-run.
    it('even when the pinned tab was closed while the drawer was open', () => {
      const run = vi.fn(() => Promise.resolve());
      const { result, tabs } = mountDialogs(run, 't1', t1, [t1]);
      act(() => result.current.openEdit(DOC));
      tabs.current = [];

      act(() => result.current.handleDocSaved());

      expect(run).not.toHaveBeenCalled();
      expect(invalidate).toHaveBeenCalledExactlyOnceWith('c1', 'shop', 'orders');
    });

    // DeleteConfirm and UpdateConfirm invalidate with their own props, because
    // by the time these run the Focused Tab can be a different collection (or
    // not a collection at all); the callbacks must not guess from it.
    it.each([
      ['a Reversible delete', 'a1'],
      ['a delete over the undo ceiling', undefined],
    ])('not from handleDeleted after %s: the dialog already did', (_name, auditId) => {
      const { result } = mountDialogs(undefined, 't1', t1);

      act(() => result.current.handleDeleted(auditId, 'Deleted', targetOf(t1)));

      expect(invalidate).not.toHaveBeenCalled();
    });

    it.each([
      ['a Reversible update-all', 'a3'],
      ['an update-all over the undo ceiling', undefined],
    ])('not from handleUpdatedAll after %s: the dialog already did', (_name, auditId) => {
      const { result } = mountDialogs(undefined, 't1', t1);

      act(() => result.current.handleUpdatedAll(auditId, '2 matched, 2 modified', targetOf(t1)));

      expect(invalidate).not.toHaveBeenCalled();
    });

    it('after Undo, which puts the documents back', async () => {
      installAtelierMock({ audit: { undo: async () => ({ restored: 1, skipped: 0 }) } });
      const { result } = mountDialogs(undefined, 't1', t1, [t1]);
      act(() => result.current.handleDeleted('a1', 'Document deleted', targetOf(t1)));

      fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));

      await waitFor(() => expect(invalidate).toHaveBeenCalledExactlyOnceWith('c1', 'shop', 'orders'));
    });

    it('not when a delete or update-all dialog is merely dismissed', () => {
      const { result } = mountDialogs(undefined, 't1', t1);
      act(() => {
        result.current.setDeleteDoc(DOC);
        result.current.openUpdateAllModal();
      });

      act(() => result.current.closeDeleteDialogs());
      act(() => result.current.closeUpdateAllModal());

      expect(invalidate).not.toHaveBeenCalled();
    });

    // Mirrors DialogStack: the dialogs take their collection from the Focused
    // Tab at render time and the callbacks bind that same tab as the write's
    // target. The focus move closes the dialogs, but a request already in
    // flight still completes and calls back.
    function DialogsHarness({
      activeRef,
      activeTabId,
      expose,
      run = () => Promise.resolve(),
      openTabs = [],
    }: {
      activeRef: React.RefObject<CollectionTab | null>;
      activeTabId: string;
      expose: (d: ReturnType<typeof useDocumentDialogs>) => void;
      run?: (override?: Partial<CollectionTab['state']>, target?: RunnerTarget) => Promise<void>;
      openTabs?: CollectionTab[];
    }) {
      const d = useDocumentDialogs({
        activeCollectionRef: activeRef,
        queryRunner: { run, cancel: () => {}, isLoading: false, isRunning: () => false },
        activeTabId,
        resolveRunnerTarget: (tabId) => {
          const t = openTabs.find((x) => x.id === tabId);
          return t ? runnerTargetOf(t) : null;
        },
        resolveNamespaceTargets: (ns) => namespaceTargetsIn(openTabs, ns),
        readOnly: false,
        isView: false,
      });
      expose(d);
      const a = activeRef.current;
      if (!a) return null;
      const target = targetOf(a);
      return (
        <>
          {d.deleteDoc !== null && (
            <DeleteConfirm
              connectionId={a.connectionId}
              dbName={a.dbName}
              collection={a.collection}
              docs={[d.deleteDoc]}
              source="document"
              connectionName="Prod"
              onClose={d.closeDeleteDialogs}
              onDeleted={(auditId, message) => d.handleDeleted(auditId, message, target)}
            />
          )}
          {d.deleteAllOpen && (
            <DeleteConfirm
              connectionId={a.connectionId}
              dbName={a.dbName}
              collection={a.collection}
              docs={[]}
              source="filter"
              connectionName="Prod"
              filter="{}"
              onClose={d.closeDeleteDialogs}
              onDeleted={(auditId, message) => d.handleDeleted(auditId, message, target)}
            />
          )}
          {d.updateAllOpen && (
            <UpdateConfirm
              connectionId={a.connectionId}
              dbName={a.dbName}
              collection={a.collection}
              filter="{}"
              onClose={d.closeUpdateAllModal}
              onUpdated={(auditId, message) => d.handleUpdatedAll(auditId, message, target)}
            />
          )}
        </>
      );
    }

    /** Opens `kind` on `orders` (t1), starts its write, moves focus to `next`, then lets the write land. */
    async function writeWhileFocusMoves(
      kind: 'delete' | 'delete-all' | 'update',
      next: CollectionTab | null,
      harness: { run?: (override?: Partial<CollectionTab['state']>, target?: RunnerTarget) => Promise<void>; openTabs?: CollectionTab[]; undo?: () => Promise<{ restored: number; skipped: number }> } = {},
    ) {
      let finish!: (v: unknown) => void;
      const inFlight = () => new Promise((r) => { finish = r; });
      installAtelierMock({
        doc: {
          deleteOne: inFlight as never,
          confirmDeleteMany: (async () => ({ count: 2, confirmToken: 'tok' })) as never,
          deleteMany: inFlight as never,
          confirmUpdateMany: (async () => ({ count: 2, confirmToken: 'tok' })) as never,
          updateMany: inFlight as never,
        },
        ...(harness.undo ? { audit: { undo: harness.undo } } : {}),
      });
      const ref = { current: t1 as CollectionTab | null };
      let hook!: ReturnType<typeof useDocumentDialogs>;
      const expose = (d: ReturnType<typeof useDocumentDialogs>) => { hook = d; };
      const harnessProps = { run: harness.run, openTabs: harness.openTabs, expose };
      const view = render(<DialogsHarness activeRef={ref} activeTabId="t1" {...harnessProps} />);

      if (kind === 'delete') {
        act(() => hook.setDeleteDoc(DOC));
        fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
      } else if (kind === 'delete-all') {
        act(() => hook.openDeleteAllModal());
        fireEvent.change(await screen.findByPlaceholderText('orders'), { target: { value: 'orders' } });
        // Disabled until the count-before-commit fetch has resolved.
        await waitFor(() => expect((screen.getByRole('button', { name: 'Delete' }) as HTMLButtonElement).disabled).toBe(false));
        fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
      } else {
        act(() => hook.openUpdateAllModal());
        fireEvent.change(await screen.findByLabelText('Update document'), { target: { value: '{"$set":{"a":1}}' } });
        fireEvent.click(screen.getByRole('button', { name: /Review/ }));
        fireEvent.change(await screen.findByPlaceholderText('orders'), { target: { value: 'orders' } });
        fireEvent.click(await screen.findByRole('button', { name: 'Update' }));
      }
      ref.current = next;
      view.rerender(<DialogsHarness activeRef={ref} activeTabId={next?.id ?? 'script1'} {...harnessProps} />);
      expect(invalidate).not.toHaveBeenCalled();

      await act(async () => {
        finish(kind === 'update' ? { matchedCount: 2, modifiedCount: 2, auditId: 'a1' } : { deletedCount: kind === 'delete' ? 1 : 2, auditId: 'a1' });
      });
    }

    it.each([
      ['delete', 'another collection tab', t2],
      ['delete', 'a tab with no collection', null],
      ['delete-all', 'another collection tab', t2],
      ['delete-all', 'a tab with no collection', null],
      ['update', 'another collection tab', t2],
      ['update', 'a tab with no collection', null],
    ] as const)('a %s that completes after focus moved to %s drops the original collection\'s sample', async (kind, _where, next) => {
      await writeWhileFocusMoves(kind, next);

      expect(invalidate).toHaveBeenCalledExactlyOnceWith('c1', 'shop', 'orders');
    });

    // The dialog's request is bound to the collection it was opened on, so the
    // refresh and the Undo it offers must follow that collection: a bare
    // re-run at completion refreshes whichever tab is focused by then (or
    // nothing, for a Script tab), and the Undo toast used to go missing.
    // Asserts the argument `run` receives, since a call count is green either way.
    it.each([
      ['delete', 'another collection tab', t2],
      ['delete', 'a tab with no collection', null],
      ['delete-all', 'another collection tab', t2],
      ['delete-all', 'a tab with no collection', null],
      ['update', 'another collection tab', t2],
      ['update', 'a tab with no collection', null],
    ] as const)('a %s that completes after focus moved to %s re-runs the written tab and offers Undo that re-runs it', async (kind, _where, next) => {
      const run = vi.fn(() => Promise.resolve());
      const undo = vi.fn(async () => ({ restored: 2, skipped: 0 }));

      await writeWhileFocusMoves(kind, next, { run, openTabs: [t1, t2], undo });

      expect(run).toHaveBeenCalledExactlyOnceWith(undefined, runnerTargetOf(t1));

      fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));

      await waitFor(() => expect(run).toHaveBeenCalledTimes(2));
      expect(undo).toHaveBeenCalledExactlyOnceWith({ entryId: 'a1' });
      expect(run).toHaveBeenLastCalledWith(undefined, runnerTargetOf(t1));
      expect(invalidate).toHaveBeenLastCalledWith('c1', 'shop', 'orders');
    });
  });
});
