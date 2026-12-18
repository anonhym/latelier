import React from 'react';
import type { Note } from '@shared/types';
import { api } from '../../api/atelier';
import { createListStore } from './listStore';

/** One entry of the store: a Note the user can read, or a count of the ones an Agent saved that cannot be opened. */
type Entry = { note: Note } | { tokenId: string; unreadable: number };

/**
 * Every Agent's Unreviewed Notes (X31 §6), read once by `useUnreviewedNotesSync`
 * in the Workspace and listed again whenever main says a Note changed. Needs
 * you groups them by Agent; the Agent page takes its count from here, so a
 * Keep or a Delete shows at once. A Note whose text cannot be opened is not
 * listed, but it is stored and "Delete all" removes it, so the store also
 * carries how many there are per Agent.
 */
const store = createListStore<Entry>({
  label: 'Unreviewed Notes',
  read: async () => {
    const { notes, unreadable } = await api.notes.listUnreviewed({});
    return [
      ...notes.map((note): Entry => ({ note })),
      ...unreadable.map((u): Entry => ({ tokenId: u.tokenId, unreadable: u.count })),
    ];
  },
  onChanged: (cb) => api.notes.onChanged(() => cb()),
});

export interface UnreviewedNotes {
  list: readonly Note[];
  /** Notes stored but not openable, by Agent token. */
  unreadable: ReadonlyMap<string, number>;
  loaded: boolean;
}

/** The Notes the user can read, and per Agent how many more cannot be opened. */
export function useUnreviewedNotes(): UnreviewedNotes {
  const snapshot = store.use();
  return React.useMemo(() => {
    const list: Note[] = [];
    const unreadable = new Map<string, number>();
    for (const e of snapshot.list) {
      if ('note' in e) list.push(e.note);
      else unreadable.set(e.tokenId, e.unreadable);
    }
    return { list, unreadable, loaded: snapshot.loaded };
  }, [snapshot]);
}

/** Every Unreviewed Note one Agent has, readable or not: what "Delete all" removes. */
export function unreviewedTotal(notes: UnreviewedNotes, tokenId: string): number {
  return notes.list.filter((n) => n.authorTokenId === tokenId).length + (notes.unreadable.get(tokenId) ?? 0);
}

export const refreshUnreviewedNotes = store.refresh;
export const useUnreviewedNotesSync = store.useSync;
export const resetUnreviewedNotesStore = store.reset;
