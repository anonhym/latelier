import type { EffectiveNote } from '@shared/types';
import { ORIGIN_BADGE } from '../references/originBadge';
import { NOTE_ORIGIN_HINT } from './noteCopy';

/**
 * Reading the effective Notes of one Connection (X31 §4). Pure, so every
 * surface asks the same question the same way. A hidden Override is a Note the
 * Connection has chosen not to show: readers drop it, and only Structure, which
 * offers Reset to shared, asks for it back.
 */

function sameTarget(n: EffectiveNote, dbName: string, collection: string, field: string): boolean {
  return n.dbName === dbName && n.collection === collection && n.field === field;
}

/** The Note a surface shows for a target, or undefined. `includeHidden` is for Structure only. */
export function noteFor(
  notes: readonly EffectiveNote[],
  dbName: string,
  collection = '',
  field = '',
  includeHidden = false,
): EffectiveNote | undefined {
  return notes.find((n) => sameTarget(n, dbName, collection, field) && (includeHidden || !n.hidden));
}

/** The Note on the Collection itself, not on one of its fields. */
export function collectionNotes(
  notes: readonly EffectiveNote[],
  dbName: string,
  collection: string,
  includeHidden = false,
): EffectiveNote[] {
  return notes.filter((n) => sameTarget(n, dbName, collection, '') && (includeHidden || !n.hidden));
}

/** Every field Note on a Collection, in path order. */
export function fieldNotes(
  notes: readonly EffectiveNote[],
  dbName: string,
  collection: string,
  includeHidden = false,
): EffectiveNote[] {
  return notes
    .filter((n) => n.dbName === dbName && n.collection === collection && n.field !== '' && (includeHidden || !n.hidden))
    .sort((a, b) => a.field.localeCompare(b.field));
}

/**
 * A sampled path as a Note names it. A sample may mark an array level with
 * `[]` (`items[].sku`, `items.[].sku`); a Note's path names no array level.
 */
export function normalizeSamplePath(sampledPath: string): string {
  return sampledPath
    .split('.')
    .map((segment) => segment.replaceAll('[]', ''))
    .filter((segment) => segment !== '')
    .join('.');
}

export function samplePathMatches(notePath: string, sampledPath: string): boolean {
  return notePath === normalizeSamplePath(sampledPath);
}

/** The Notes whose field no sampled path names: kept and listed, never removed. */
export function notesNotSeen(notes: readonly EffectiveNote[], sampledPaths: readonly string[]): EffectiveNote[] {
  const seen = new Set(sampledPaths.map(normalizeSamplePath));
  return notes.filter((n) => !seen.has(n.field));
}

/** X23's badge for where a Note came from, worded for a Note. */
export function noteOriginBadge(note: Pick<EffectiveNote, 'origin'>): { label: string; hint: string } {
  return { label: ORIGIN_BADGE[note.origin].label, hint: NOTE_ORIGIN_HINT[note.origin] };
}
