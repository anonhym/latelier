import { useSyncExternalStore } from 'react';
import { api } from '../api/atelier';

/** Mirror the `ui.builder.*` entries in `electron/ipc/prefKeys.ts`; unset means on. */
export const AUTO_CONVERT_PREF_KEY = 'ui.builder.autoConvert';
export const MATCH_EITHER_PREF_KEY = 'ui.builder.matchEither';

export interface BuilderPrefs {
  /** A value that reads as the new field's sampled type is converted on the spot, not only offered. */
  autoConvert: boolean;
  /** A mixed field offers "Match either". */
  matchEither: boolean;
}

const DEFAULTS: Readonly<BuilderPrefs> = { autoConvert: true, matchEither: true };

const KEYS: Record<keyof BuilderPrefs, string> = {
  autoConvert: AUTO_CONVERT_PREF_KEY,
  matchEither: MATCH_EITHER_PREF_KEY,
};

/** A module-level store: every open row reads it and Settings updates it live. */
let prefs: Readonly<BuilderPrefs> = DEFAULTS;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function apply(patch: Partial<BuilderPrefs>): void {
  prefs = { ...prefs, ...patch };
  for (const l of listeners) l();
}

export async function loadBuilderPrefs(): Promise<void> {
  const [autoConvert, matchEither] = await Promise.all(
    [AUTO_CONVERT_PREF_KEY, MATCH_EITHER_PREF_KEY].map((key) => api.prefs.get<boolean>(key)),
  );
  apply({ autoConvert: autoConvert !== false, matchEither: matchEither !== false });
}

/** Applies at once, and goes back if the save fails. */
export async function setBuilderPref(name: keyof BuilderPrefs, next: boolean): Promise<void> {
  const prev = prefs[name];
  apply({ [name]: next });
  try {
    await api.prefs.set(KEYS[name], next);
  } catch (err) {
    apply({ [name]: prev });
    throw err;
  }
}

export function useBuilderPrefs(): Readonly<BuilderPrefs> {
  return useSyncExternalStore(subscribe, () => prefs);
}

/** Test hook: back to the defaults. */
export function resetBuilderPrefs(): void {
  apply(DEFAULTS);
}
