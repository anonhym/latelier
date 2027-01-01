import { useSyncExternalStore } from 'react';
import { api } from '../api/atelier';

/** Mirror the `ui.builder.*` entries in `electron/ipc/prefKeys.ts`; unset means on. */
export const AUTO_CONVERT_PREF_KEY = 'ui.builder.autoConvert';
export const MATCH_EITHER_PREF_KEY = 'ui.builder.matchEither';
export const RANK_OPERATORS_PREF_KEY = 'ui.builder.rankOperators';
/** How many times each operator was picked in the list. */
export const OPERATOR_PICKS_PREF_KEY = 'ui.builder.operatorPicks';

export interface BuilderPrefs {
  /** A value that reads as the new field's sampled type is converted on the spot, not only offered. */
  autoConvert: boolean;
  /** A mixed field offers "Match either". */
  matchEither: boolean;
  /** The operator list puts the most picked operators first in their class. */
  rankOperators: boolean;
}

const DEFAULTS: Readonly<BuilderPrefs> = { autoConvert: true, matchEither: true, rankOperators: true };

const KEYS: Record<keyof BuilderPrefs, string> = {
  autoConvert: AUTO_CONVERT_PREF_KEY,
  matchEither: MATCH_EITHER_PREF_KEY,
  rankOperators: RANK_OPERATORS_PREF_KEY,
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

let picks: Readonly<Record<string, number>> = {};

export async function loadBuilderPrefs(): Promise<void> {
  const [autoConvert, matchEither, rankOperators] = await Promise.all(
    Object.values(KEYS).map((key) => api.prefs.get<boolean>(key)),
  );
  picks = (await api.prefs.get<Record<string, number>>(OPERATOR_PICKS_PREF_KEY)) ?? {};
  apply({
    autoConvert: autoConvert !== false,
    matchEither: matchEither !== false,
    rankOperators: rankOperators !== false,
  });
}

/** The counts to rank by: none while ranking is off. */
export function operatorPicks(): Readonly<Record<string, number>> {
  return prefs.rankOperators ? picks : {};
}

/**
 * Counts a pick from the operator list. Nothing is counted while ranking is
 * off. The stored counts are read first, so a pick made before they loaded
 * adds to them rather than replacing them.
 */
export async function recordOperatorPick(op: string): Promise<void> {
  if (!prefs.rankOperators) return;
  const stored = (await api.prefs.get<Record<string, number>>(OPERATOR_PICKS_PREF_KEY)) ?? {};
  picks = { ...stored, [op]: (stored[op] ?? 0) + 1 };
  await api.prefs.set(OPERATOR_PICKS_PREF_KEY, picks);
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
  picks = {};
  apply(DEFAULTS);
}
