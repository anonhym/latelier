import React from 'react';
import type { SavedQuery, SavedScriptPayload, ScriptTab, ScriptTabState } from '@shared/types';
import { api, getErrorMessage, isIpcError } from '../../api/atelier';
import { notify } from '../../theme/notifications';
import { scriptPayload, scriptRename, scriptUnsaved, storedScript } from '../../state/savedScript';

/** The save dialog of one tab, holding what the tab held when it opened. */
interface SaveRequest {
  tabId: string;
  initialName: string;
  payload: SavedScriptPayload;
}

export interface ScriptSave {
  /** The tab differs from the Saved Script it is linked to. */
  unsaved: boolean;
  canSave: boolean;
  canSaveAs: boolean;
  save: () => void;
  saveAs: () => void;
  dialog: {
    initialName: string;
    create: (fields: { name: string; description: string | undefined }) => Promise<SavedQuery>;
    onSaved: (saved: SavedQuery) => void;
    onClose: () => void;
  } | null;
}

/**
 * Save and Save as for a script tab (W20 §3.2). `onPatch` must belong to `tab`:
 * a save can land after the user has moved to another script tab, and linking
 * that one would have its next Save overwrite this script.
 */
export function useScriptSave(tab: ScriptTab, onPatch: (patch: Partial<ScriptTabState>) => void): ScriptSave {
  const { state, connectionId } = tab;
  const [request, setRequest] = React.useState<SaveRequest | null>(null);
  // By tab: one ScriptTab serves them all, and each may have a save on its way.
  const saving = React.useRef(new Set<string>());

  const unsaved = scriptUnsaved(state);
  const canSaveAs = state.source.trim() !== '';
  const canSave = canSaveAs && (unsaved || !state.savedId);

  const ask = (initialName: string) => setRequest({ tabId: tab.id, initialName, payload: scriptPayload(state) });

  const update = async (savedId: string) => {
    if (saving.current.has(tab.id)) return;
    saving.current.add(tab.id);
    const payload = scriptPayload(state);
    const name = scriptRename(state);
    try {
      const saved = await api.saved.update({ id: savedId, patch: { ...(name ? { name } : {}), payload } });
      // What was sent, not what the tab holds by now: an edit made meanwhile is still unsaved.
      onPatch({ stored: storedScript(saved.name, payload) });
      notify.success(`Saved script “${saved.name}”`);
    } catch (e) {
      if (isIpcError(e) && e.code === 'NOT_FOUND') {
        onPatch({ savedId: undefined, stored: undefined });
        notify.info('This saved script no longer exists. Name it to save it again.');
        ask(state.title.trim());
        return;
      }
      notify.error(
        isIpcError(e) && e.code === 'CONFLICT'
          ? `A script named “${name}” already exists on this connection.`
          : getErrorMessage(e, String(e)),
        { title: 'Save failed' },
      );
    } finally {
      saving.current.delete(tab.id);
    }
  };

  const save = () => {
    if (!canSave) return;
    if (state.savedId) void update(state.savedId);
    else ask(state.title.trim());
  };
  const saveAs = () => {
    if (!canSaveAs) return;
    const title = state.title.trim();
    ask(state.savedId && title ? `${title} (copy)` : title);
  };

  const open = request?.tabId === tab.id ? request : null;
  return {
    unsaved,
    canSave,
    canSaveAs,
    save,
    saveAs,
    dialog: open && {
      initialName: open.initialName,
      create: ({ name, description }) =>
        api.saved.create({
          connectionId,
          kind: 'script',
          name,
          payload: { ...open.payload, ...(description ? { description } : {}) },
        }),
      onSaved: (saved) => {
        onPatch({ savedId: saved.id, title: saved.name, stored: storedScript(saved.name, open.payload) });
        notify.success(`Saved script “${saved.name}”`);
      },
      onClose: () => setRequest(null),
    },
  };
}
