import React from 'react';
import { api } from '../api/atelier';
import { isTimeZone, type TimeZone } from '../utils/dateTime';
import { logFailure } from '../utils/rendererLog';

/** Mirrors the `ui.timeZone` entry in `electron/ipc/prefKeys.ts`; unset means Local (X01 §9). */
export const TIME_ZONE_PREF_KEY = 'ui.timeZone';

/** What the preference holds for "the machine's own zone, whichever it is". */
export const LOCAL_TIME_ZONE = 'local';

// One store for the whole renderer, read by the component that prints a date:
// a switch then re-renders every date on screen, memoised rows included.
let current: TimeZone;
// What the preference holds, as far as is known: where a failed save goes back to.
let saved: TimeZone;
// Set once the user picks a zone: a stored value read after that is older than
// the pick and must not replace it.
let chosen = false;
// Set once a save has gone through: from then on `saved` is newer than any read.
let saveSettled = false;
// Bumped by a reset so a read still in flight cannot land on the new state.
let epoch = 0;
let loaded = false;
const listeners = new Set<() => void>();

/** Back to the first-launch state. Specs call it so one test's choice never reaches the next. */
export function resetTimeZoneStore(): void {
  current = undefined;
  saved = undefined;
  chosen = false;
  saveSettled = false;
  loaded = false;
  epoch += 1;
  listeners.clear();
}

function publish(next: TimeZone): void {
  if (next === current) return;
  current = next;
  listeners.forEach((fn) => fn());
}

function load(): void {
  loaded = true;
  const startedIn = epoch;
  api.prefs
    .get<unknown>(TIME_ZONE_PREF_KEY)
    .then((stored) => {
      if (startedIn !== epoch || stored === null || stored === undefined || stored === LOCAL_TIME_ZONE) return;
      // A zone this build does not know would throw in every cell that prints a date.
      if (!isTimeZone(stored)) throw new Error('The stored time zone is not one this build knows; showing local time.');
      if (saveSettled) return;
      saved = stored;
      if (!chosen) publish(stored);
    })
    .catch((err) => logFailure('loading the time zone', err));
}

function subscribe(fn: () => void): () => void {
  if (!loaded) load();
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

const getSnapshot = () => current;

/** The zone dates are shown in; undefined is the machine's own. */
export function useTimeZone(): TimeZone {
  return React.useSyncExternalStore(subscribe, getSnapshot);
}

/** Shows dates in `next` at once and stores it. A failed save puts the stored zone back and rejects. */
export async function setTimeZone(next: TimeZone): Promise<void> {
  chosen = true;
  publish(next);
  try {
    await api.prefs.set(TIME_ZONE_PREF_KEY, next ?? LOCAL_TIME_ZONE);
    saved = next;
    saveSettled = true;
  } catch (err) {
    // A newer pick made while this save was failing stays.
    if (current === next) publish(saved);
    throw err;
  }
}
