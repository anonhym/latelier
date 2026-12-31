import type { CollectionTab, SavedQuerySummary, ScriptTab } from '@shared/types';
import type { WorkspaceTabsState } from '../../state/workspaceTabs';
import { getErrorMessage, isIpcError } from '../../api/atelier';
import { notify } from '../../theme/notifications';
import { confirmDestructive } from '../../utils/confirm';
import { scriptRename } from '../../state/savedScript';

// What the saved-queries UI does with a saved query, shared with the palette's
// Saved objects so the two cannot drift apart.

/** The question the saved list asks before deleting one; true to go ahead. */
export function confirmDeleteSaved(target: Pick<SavedQuerySummary, 'name' | 'kind'>): Promise<boolean> {
  return confirmDestructive({
    title: `Delete "${target.name}"?`,
    body: `This removes the saved ${target.kind === 'script' ? 'script' : 'query'}. This action cannot be undone.`,
    confirmLabel: 'Delete',
  });
}

/** Gives every open pipeline tab of saved pipeline `savedId` its new name. */
export function renameOpenPipelines(
  tabs: Pick<WorkspaceTabsState, 'tabs' | 'patchAggregationState'>,
  savedId: string,
  name: string,
): void {
  for (const t of tabs.tabs) {
    if (t.kind === 'collection' && t.state.aggregation?.savedId === savedId) tabs.patchAggregationState(t.id, { name });
  }
}

/**
 * Unlinks every open pipeline tab of a deleted saved pipeline (W09 §9). Its
 * stages stay, marked unsaved: that may be the only copy left, and Save is
 * only offered for unsaved changes.
 */
export function unlinkOpenPipelines(
  tabs: Pick<WorkspaceTabsState, 'tabs' | 'patchAggregationState'>,
  savedId: string,
): void {
  for (const t of tabs.tabs) {
    if (t.kind !== 'collection' || t.state.aggregation?.savedId !== savedId) continue;
    tabs.patchAggregationState(t.id, {
      savedId: undefined,
      name: undefined,
      ...(t.state.aggregation.stages.length > 0 ? { dirty: true } : {}),
    });
  }
}

/**
 * Opens a saved pipeline on its collection's Aggregation view. Main loads the
 * stored stages and refuses a pipeline deleted since the list loaded: that
 * says so rather than leave the click doing nothing. Null when the tab kept
 * its unsaved edits instead, or the open failed.
 */
export function openSavedPipeline(
  tabs: Pick<WorkspaceTabsState, 'openAggregation'>,
  saved: Pick<SavedQuerySummary, 'id' | 'name' | 'connectionId' | 'dbName' | 'collection'>,
): Promise<CollectionTab | null> {
  return tabs
    .openAggregation({
      connectionId: saved.connectionId,
      dbName: saved.dbName,
      collection: saved.collection,
      savedId: saved.id,
      name: saved.name,
    })
    .catch((e: unknown) => sayNotOpened(saved.name, e));
}

function sayNotOpened(name: string, e: unknown): null {
  notify.error(
    // Main's NOT_FOUND text names the row by its id.
    isIpcError(e) && e.code === 'NOT_FOUND' ? 'It no longer exists.' : getErrorMessage(e, String(e)),
    { title: `Could not open “${name}”` },
  );
  return null;
}

/** Opens a Saved Script, or focuses the tab it is open in (W20 §4). Null when main refused it, having said so. */
export function openSavedScript(
  tabs: Pick<WorkspaceTabsState, 'openScript'>,
  saved: Pick<SavedQuerySummary, 'id' | 'name' | 'connectionId'>,
): Promise<ScriptTab | null> {
  return tabs
    .openScript({ connectionId: saved.connectionId, savedId: saved.id })
    .catch((e: unknown) => sayNotOpened(saved.name, e));
}

type ScriptTabs = Pick<WorkspaceTabsState, 'tabs' | 'patchScriptState'>;

/** Gives the open tab of Saved Script `savedId` its new name, unless its title holds an edit of the user's. */
export function renameOpenScript(tabs: ScriptTabs, savedId: string, name: string): void {
  for (const t of tabs.tabs) {
    if (t.kind !== 'script' || t.state.savedId !== savedId || !t.state.stored) continue;
    tabs.patchScriptState(t.id, {
      stored: { ...t.state.stored, name },
      ...(scriptRename(t.state) === undefined ? { title: name } : {}),
    });
  }
}

/** Unlinks the open tab of a deleted Saved Script. Its text stays: that is the only copy left (W20 §5). */
export function unlinkOpenScript(tabs: ScriptTabs, savedId: string): void {
  for (const t of tabs.tabs) {
    if (t.kind === 'script' && t.state.savedId === savedId) {
      tabs.patchScriptState(t.id, { savedId: undefined, stored: undefined });
    }
  }
}
