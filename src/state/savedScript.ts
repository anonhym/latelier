import type { SavedScriptPayload, ScriptTabState, StoredScript } from '@shared/types';

// What a script tab's text is compared with, and what its Save sends (W20 §3).

/** The Timeout a tab with none set runs with. */
export const DEFAULT_SCRIPT_TIMEOUT_MS = 60_000;

/** The payload Save stores for a tab. A blank database is left out: it means the Connection's default. */
export function scriptPayload(state: Pick<ScriptTabState, 'source' | 'dbName' | 'maxTimeMs'>): SavedScriptPayload {
  const dbName = state.dbName?.trim();
  return {
    kind: 'script',
    source: state.source,
    ...(dbName ? { dbName } : {}),
    maxTimeMs: state.maxTimeMs ?? DEFAULT_SCRIPT_TIMEOUT_MS,
  };
}

/** What a tab holds as `stored` once `payload` is saved under `name`. */
export function storedScript(name: string, payload: SavedScriptPayload): StoredScript {
  const { source, dbName, maxTimeMs } = payload;
  return { name, source, dbName, maxTimeMs };
}

/** The new name a tab's title gives its Saved Script, or undefined while it gives none. */
export function scriptRename(state: Pick<ScriptTabState, 'title' | 'stored'>): string | undefined {
  const title = state.title.trim();
  return title && title !== state.stored?.name ? title : undefined;
}

/**
 * Whether a tab differs from the Saved Script it is linked to. A comparison and
 * not a flag, so undoing an edit clears it. An unlinked tab never does: nothing
 * was saved that it could differ from.
 */
export function scriptUnsaved(state: ScriptTabState): boolean {
  const { savedId, stored } = state;
  if (!savedId || !stored) return false;
  if (scriptRename(state) !== undefined) return true;
  const now = scriptPayload(state);
  const then = scriptPayload(stored);
  return now.source !== then.source || now.dbName !== then.dbName || now.maxTimeMs !== then.maxTimeMs;
}
