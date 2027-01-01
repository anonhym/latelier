import { useSyncExternalStore } from 'react';
import { api } from '../api/atelier';

/** Mirrors `VERBOSE_LOGGING_KEY` in `electron/ipc/prefKeys.ts`. */
export const VERBOSE_LOGGING_PREF_KEY = 'logging.verbose';

/**
 * Whether the log is verbose (F06 §8). Main acts on the stored preference; this
 * copy is what the Settings switch and the on-screen sign read.
 */
let on = false;
/** Counts the user's changes, so a read that began before one is dropped. */
let changes = 0;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function apply(next: boolean): void {
  on = next;
  for (const l of listeners) l();
}

export async function loadVerboseLogging(): Promise<void> {
  const before = changes;
  const stored = await api.prefs.get<boolean>(VERBOSE_LOGGING_PREF_KEY);
  if (changes === before) apply(stored === true);
}

/** Shows the new value at once and takes it back if it could not be saved. */
export async function setVerboseLogging(next: boolean): Promise<void> {
  const prev = on;
  changes += 1;
  apply(next);
  try {
    await api.prefs.set(VERBOSE_LOGGING_PREF_KEY, next);
  } catch (err) {
    apply(prev);
    throw err;
  }
}

export function useVerboseLogging(): boolean {
  return useSyncExternalStore(subscribe, () => on);
}
