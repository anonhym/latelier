import { useSyncExternalStore } from 'react';
import { api } from '../api/atelier';
import { DEFAULT_QUERY_TIME_LIMIT, QUERY_TIME_LIMIT_OPTIONS } from '../pages/Workspace/queryCaps';

/** Mirrors `QUERY_TIME_LIMIT_KEY` in `electron/ipc/prefKeys.ts`. */
export const QUERY_TIME_LIMIT_PREF_KEY = 'query.timeLimitSeconds';

/**
 * Query time limit, in seconds, as the renderer words it. Main enforces the
 * stored preference; this copy only keeps the Query bar's text true, so it is
 * a module-level store that every open tab reads and Settings updates live.
 */
let seconds = DEFAULT_QUERY_TIME_LIMIT;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function applyQueryTimeLimit(next: number): void {
  seconds = next;
  for (const l of listeners) l();
}

/** Reads the stored limit. One that is unset, or not a choice Settings offers, is the default, as in main. */
export async function loadQueryTimeLimit(): Promise<void> {
  const stored = await api.prefs.get<number>(QUERY_TIME_LIMIT_PREF_KEY);
  applyQueryTimeLimit(
    stored !== null && QUERY_TIME_LIMIT_OPTIONS.includes(stored) ? stored : DEFAULT_QUERY_TIME_LIMIT,
  );
}

export function useQueryTimeLimit(): number {
  return useSyncExternalStore(subscribe, () => seconds);
}
