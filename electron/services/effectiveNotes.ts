import type { EffectiveNote, Note } from '@shared/types';

/** A Note is identified by what it describes, never by its text. */
export function noteKey(n: Pick<Note, 'dbName' | 'collection' | 'field'>): string {
  return JSON.stringify([n.dbName, n.collection, n.field]);
}

/**
 * What a Connection reads once its own Notes and its Family's are resolved
 * (X31 §4), the same steps as Reference Rules. A Connection row whose key
 * matches a Family row replaces it and becomes an `override`; a hidden
 * Override stays in the set so the shared Note it hides stays hidden on this
 * Connection. A hidden Connection row with no shared counterpart hides
 * nothing and is dropped. Other Connection rows are `local`, and a Family row
 * nothing replaces is `shared`. A shared Note on a Database or Collection the
 * Connection's server lacks is still listed: it matches nothing at read time.
 *
 * Sorted by Database, Collection and field via `localeCompare`.
 */
export function effectiveNotes(connectionRows: Note[], familyRows: Note[]): EffectiveNote[] {
  const sharedByKey = new Map(familyRows.map((n) => [noteKey(n), n]));
  const ownKeys = new Set<string>();
  const out: EffectiveNote[] = [];

  for (const row of connectionRows) {
    const key = noteKey(row);
    ownKeys.add(key);
    const shared = sharedByKey.get(key);
    if (shared) out.push({ ...row, origin: 'override', sharedNoteId: shared.id });
    else if (!row.hidden) out.push({ ...row, origin: 'local' });
  }
  for (const row of familyRows) {
    if (!ownKeys.has(noteKey(row))) out.push({ ...row, origin: 'shared' });
  }

  return out.sort(
    (a, b) =>
      a.dbName.localeCompare(b.dbName) ||
      a.collection.localeCompare(b.collection) ||
      a.field.localeCompare(b.field),
  );
}

/** What every reader but Structure shows: a hidden Override is gone, not listed. */
export function visibleNotes(notes: readonly EffectiveNote[]): EffectiveNote[] {
  return notes.filter((n) => !n.hidden);
}
