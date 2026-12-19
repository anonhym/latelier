import React from 'react';
import type { EffectiveNote } from '@shared/types';
import { api, getErrorMessage } from '../../api/atelier';
import { onFamilyChanged } from '../connections/familyChanged';

/**
 * The effective Notes of each Connection a surface has asked about (X31 §7),
 * read once and listed again whenever main says a Note changed or a Family
 * did. Every surface reads this one copy, so the table header, the suggestions,
 * the navigator and Structure cannot disagree.
 */
export interface ConnectionNotes {
  notes: readonly EffectiveNote[];
  /** False until the first list for this Connection has settled. */
  loaded: boolean;
  loading: boolean;
  error: string | null;
}

const EMPTY: ConnectionNotes = { notes: [], loaded: false, loading: false, error: null };

const entries = new Map<string, ConnectionNotes>();
// A Connection is listed again only while something reads it; the count of readers decides.
const readers = new Map<string, number>();
const listeners = new Set<() => void>();
// Only the newest list per Connection may settle: a slower answer for an older read must not overwrite a newer one.
const newest = new Map<string, number>();
let detach: (() => void) | null = null;

function emit(): void {
  for (const l of listeners) l();
}

function put(connectionId: string, entry: ConnectionNotes): void {
  entries.set(connectionId, entry);
  emit();
}

export function getNotesSnapshot(connectionId: string): ConnectionNotes {
  return entries.get(connectionId) ?? EMPTY;
}

/** Lists the Connection's Notes again. A failure is kept on the entry, beside the last good list. */
export async function refreshNotes(connectionId: string): Promise<void> {
  const mine = (newest.get(connectionId) ?? 0) + 1;
  newest.set(connectionId, mine);
  const before = getNotesSnapshot(connectionId);
  put(connectionId, { ...before, loading: true });
  try {
    const notes = await api.notes.list({ connectionId });
    if (newest.get(connectionId) === mine) put(connectionId, { notes, loaded: true, loading: false, error: null });
  } catch (err) {
    if (newest.get(connectionId) === mine) {
      put(connectionId, {
        notes: getNotesSnapshot(connectionId).notes,
        loaded: true,
        loading: false,
        error: getErrorMessage(err, 'Notes could not be read'),
      });
    }
  }
}

function refreshAllRead(): void {
  for (const id of readers.keys()) void refreshNotes(id);
}

function attach(): void {
  if (detach) return;
  // Main's hint names a Connection, a Family or nothing. The renderer does not know a Family's members, so anything but a single Connection lists every Connection it reads.
  const offPush = api.notes.onChanged((event) => {
    const only = event.connectionId;
    if (only !== undefined && !event.familyId) {
      if (readers.has(only)) void refreshNotes(only);
      return;
    }
    refreshAllRead();
  });
  const offFamily = onFamilyChanged(refreshAllRead);
  detach = () => {
    offPush();
    offFamily();
  };
}

/** Starts reading a Connection's Notes for one reader. Returns the stop. */
export function subscribeNotes(connectionId: string, listener: () => void): () => void {
  listeners.add(listener);
  readers.set(connectionId, (readers.get(connectionId) ?? 0) + 1);
  attach();
  // The first reader of a Connection lists it; a second finds the copy already there.
  if ((readers.get(connectionId) ?? 0) === 1) void refreshNotes(connectionId);
  return () => {
    listeners.delete(listener);
    const left = (readers.get(connectionId) ?? 1) - 1;
    if (left > 0) {
      readers.set(connectionId, left);
      return;
    }
    readers.delete(connectionId);
    // Nothing reads it now, so a push would be missed: the next reader lists again.
    if (readers.size === 0 && detach) {
      detach();
      detach = null;
    }
  };
}

/** Forgets every copy and every reader; for tests. */
export function resetNotesStore(): void {
  entries.clear();
  readers.clear();
  newest.clear();
  listeners.clear();
  detach?.();
  detach = null;
}

export interface UseConnectionNotesResult {
  notes: readonly EffectiveNote[];
  /** The first read has settled, with a list or with an error. */
  loaded: boolean;
  loading: boolean;
  error: string | null;
  reload: () => Promise<void>;
}

/** The effective Notes of a Connection, hidden Overrides included; `noteFor` and its siblings drop them for every reader but Structure. */
export function useConnectionNotes(connectionId: string | null): UseConnectionNotesResult {
  const subscribe = React.useCallback(
    (listener: () => void) => (connectionId === null ? () => undefined : subscribeNotes(connectionId, listener)),
    [connectionId],
  );
  const snapshot = React.useSyncExternalStore(
    subscribe,
    () => (connectionId === null ? EMPTY : getNotesSnapshot(connectionId)),
  );
  const reload = React.useCallback(
    () => (connectionId === null ? Promise.resolve() : refreshNotes(connectionId)),
    [connectionId],
  );
  return { notes: snapshot.notes, loaded: snapshot.loaded, loading: snapshot.loading, error: snapshot.error, reload };
}
