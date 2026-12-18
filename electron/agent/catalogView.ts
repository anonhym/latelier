import type { EffectiveNote, EffectiveReferenceRule } from '@shared/types';
import { normalizeSamplePath } from '../../src/utils/notePath.ts';
import { cutName, isDeniedCollection, isDeniedDatabase } from './namespaceGuard.ts';

/**
 * What an Agent reads of a Note, and the pure steps that build the Catalog
 * tools' answers (X31 §5). No I/O here: a tool reads the names, Notes and rules
 * and hands them over.
 */

/** A Note as an Agent reads it: the text, and a mark when an Agent saved it without the user's review. Never the author, never where it came from. */
export interface AgentNote {
  text: string;
  unreviewed?: true;
}

export function agentNoteView(note: Pick<EffectiveNote, 'text' | 'reviewed'>): AgentNote {
  return note.reviewed ? { text: note.text } : { text: note.text, unreviewed: true };
}

/** The Notes an Agent may read: none a Connection hides, none on a namespace X27 §7.4 denies. */
export function agentVisibleNotes(notes: readonly EffectiveNote[]): EffectiveNote[] {
  return notes.filter((n) => !n.hidden && !isDeniedDatabase(n.dbName) && !isDeniedCollection(n.collection));
}

/** A rule with either end in a denied namespace is left out: an Agent never learns of those. */
export function ruleVisible(r: EffectiveReferenceRule): boolean {
  return (
    !isDeniedDatabase(r.sourceDb) &&
    !isDeniedCollection(r.sourceCollection) &&
    !isDeniedDatabase(r.targetDb) &&
    !isDeniedCollection(r.targetCollection)
  );
}

export interface AgentRule {
  sourceDb: string;
  sourceCollection: string;
  sourceField: string;
  targetDb: string;
  targetCollection: string;
  targetField: string;
  enabled: boolean;
}

/** A rule as `list_references` writes it: every name cut. */
export function agentRuleView(r: EffectiveReferenceRule): AgentRule {
  return {
    sourceDb: cutName(r.sourceDb),
    sourceCollection: cutName(r.sourceCollection),
    sourceField: cutName(r.sourceField),
    targetDb: cutName(r.targetDb),
    targetCollection: cutName(r.targetCollection),
    targetField: cutName(r.targetField),
    enabled: r.enabled,
  };
}

/** The effective rules out of a Collection (it is the source) and into it (it is the target). A rule from a Collection to itself is in both. */
export function rulesBothWays(
  rules: readonly EffectiveReferenceRule[],
  dbName: string,
  collection: string,
): { out: AgentRule[]; in: AgentRule[] } {
  return {
    out: rules.filter((r) => r.sourceDb === dbName && r.sourceCollection === collection).map(agentRuleView),
    in: rules.filter((r) => r.targetDb === dbName && r.targetCollection === collection).map(agentRuleView),
  };
}

/**
 * Splits a Collection's field Notes into those a sampled path names and those
 * no sampled path does, matching as the workspace does (an array level in a
 * sampled path is ignored). `byPath` is keyed by the sampled path.
 */
export function attachFieldNotes(
  sampledPaths: readonly string[],
  fieldNotes: readonly EffectiveNote[],
): { byPath: Map<string, EffectiveNote>; notSeen: EffectiveNote[] } {
  const byField = new Map(fieldNotes.map((n) => [n.field, n] as const));
  const byPath = new Map<string, EffectiveNote>();
  const seen = new Set<string>();
  for (const path of sampledPaths) {
    const field = normalizeSamplePath(path);
    const note = byField.get(field);
    if (note === undefined) continue;
    byPath.set(path, note);
    seen.add(field);
  }
  const notSeen = fieldNotes.filter((n) => !seen.has(n.field)).sort((a, b) => a.field.localeCompare(b.field));
  return { byPath, notSeen };
}

/** What a count may still do: nothing, or one `estimatedDocumentCount` bounded by `maxTimeMS`. */
export type CountPlan = { skip: true } | { skip: false; maxTimeMS: number };

/** Below this much time left, a count is not tried: it would only fail. */
export const COUNT_RESERVE_MS = 250;

/**
 * Whether the next count may run: not when less than the reserve is left
 * before `deadline`, else with the smaller of `capMs` and the time left.
 * Takes the clock as `now`, so a test can spend the deadline.
 */
export function countPlan(deadline: number, now: number, capMs: number): CountPlan {
  const remaining = deadline - now;
  if (remaining < COUNT_RESERVE_MS) return { skip: true };
  return { skip: false, maxTimeMS: Math.min(capMs, remaining) };
}

/** The most matches `search_catalog` returns. */
export const MAX_MATCHES = 50;

export interface CatalogMatch {
  kind: 'database' | 'collection' | 'field';
  database: string;
  collection?: string;
  field?: string;
  matchedIn: 'name' | 'note' | 'reference';
  note?: AgentNote;
}

export interface SearchCatalogInput {
  /** Already checked for length by the tool. */
  query: string;
  /** Narrows the search to one Database: its name, its Collections, and the Notes and rules that touch it. */
  database?: string;
  databases: readonly string[];
  collectionsByDatabase: ReadonlyMap<string, readonly string[]>;
  /** Visible Notes only (`agentVisibleNotes`). */
  notes: readonly EffectiveNote[];
  /** Visible rules only (`ruleVisible`). */
  rules: readonly EffectiveReferenceRule[];
}

const KIND_ORDER: Record<CatalogMatch['kind'], number> = { database: 0, collection: 1, field: 2 };
const WHERE_ORDER: Record<CatalogMatch['matchedIn'], number> = { name: 0, note: 1, reference: 2 };

function matchKey(m: CatalogMatch): string {
  return JSON.stringify([m.kind, m.database, m.collection ?? '', m.field ?? '', m.matchedIn]);
}

/** Case-insensitive substring match of what needs no sample: names, Note text and target, and both ends of every rule. */
export function searchCatalog(input: SearchCatalogInput): { matches: CatalogMatch[]; total: number } {
  const query = input.query.toLowerCase();
  const has = (text: string): boolean => text.toLowerCase().includes(query);
  const inScope = (db: string): boolean => input.database === undefined || db === input.database;

  const noteAt = new Map<string, EffectiveNote>();
  for (const n of input.notes) noteAt.set(JSON.stringify([n.dbName, n.collection, n.field]), n);
  const noteOf = (db: string, collection: string, field: string): AgentNote | undefined => {
    const n = noteAt.get(JSON.stringify([db, collection, field]));
    return n === undefined ? undefined : agentNoteView(n);
  };

  const found = new Map<string, CatalogMatch>();
  const add = (
    kind: CatalogMatch['kind'],
    database: string,
    collection: string,
    field: string,
    matchedIn: CatalogMatch['matchedIn'],
  ): void => {
    const match: CatalogMatch = { kind, database: cutName(database), matchedIn };
    if (kind !== 'database') match.collection = cutName(collection);
    if (kind === 'field') match.field = cutName(field);
    const note = noteOf(database, collection, field);
    if (note !== undefined) match.note = note;
    found.set(matchKey(match), match);
  };

  for (const db of input.databases) {
    if (inScope(db) && has(db)) add('database', db, '', '', 'name');
  }
  for (const [db, collections] of input.collectionsByDatabase) {
    if (!inScope(db)) continue;
    for (const collection of collections) if (has(collection)) add('collection', db, collection, '', 'name');
  }
  for (const n of input.notes) {
    if (!inScope(n.dbName)) continue;
    const kind = n.field !== '' ? 'field' : n.collection !== '' ? 'collection' : 'database';
    if (has(n.text)) add(kind, n.dbName, n.collection, n.field, 'note');
    // A Collection Note whose collection nobody listed (a database past the first 20, or a Family Note on a collection this member lacks) is still found by its name.
    if (kind === 'collection' && has(n.collection)) add('collection', n.dbName, n.collection, '', 'name');
    // A field has no other way in than its own Note.
    if (kind === 'field' && has(n.field)) add('field', n.dbName, n.collection, n.field, 'name');
  }
  for (const r of input.rules) {
    const ends = [
      { db: r.sourceDb, collection: r.sourceCollection, field: r.sourceField },
      { db: r.targetDb, collection: r.targetCollection, field: r.targetField },
    ];
    for (const end of ends) {
      if (!inScope(end.db)) continue;
      if (has(end.field)) add('field', end.db, end.collection, end.field, 'reference');
      else if (has(end.collection)) add('collection', end.db, end.collection, '', 'reference');
      else if (has(end.db)) add('database', end.db, '', '', 'reference');
    }
  }

  const all = [...found.values()].sort(
    (a, b) =>
      KIND_ORDER[a.kind] - KIND_ORDER[b.kind] ||
      a.database.localeCompare(b.database) ||
      (a.collection ?? '').localeCompare(b.collection ?? '') ||
      (a.field ?? '').localeCompare(b.field ?? '') ||
      WHERE_ORDER[a.matchedIn] - WHERE_ORDER[b.matchedIn],
  );
  return { matches: all.slice(0, MAX_MATCHES), total: all.length };
}
