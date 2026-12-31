import type { EffectiveReferenceRule } from '@shared/types';
import { api, isIpcError } from '../../api/atelier';
import { onFamilyChanged } from '../connections/familyChanged';

/**
 * The enabled effective Reference Rules of each Collection a surface has asked
 * about (X05 §6), read once and shared by every reader. A copy lives only while
 * something reads it and is read again on every announced rule change, so there
 * is no lifetime to choose: a tab and the drawer over it cannot disagree, and
 * reopening a Collection always asks again.
 */
export interface CollectionRules {
  rules: EffectiveReferenceRule[];
  /** False until the first read for this Collection has settled, with rules or with an error. */
  loaded: boolean;
  loading: boolean;
  error: string | null;
}

export interface RulesTarget {
  connectionId: string;
  dbName: string;
  collection: string;
}

interface Entry {
  target: RulesTarget;
  snapshot: CollectionRules;
  listeners: Set<() => void>;
  /** The newest read. Only it may settle: a slower answer to an older one must not overwrite it. */
  newest: symbol | null;
}

const UNREAD: CollectionRules = { rules: [], loaded: false, loading: true, error: null };

const entries = new Map<string, Entry>();
let detach: (() => void) | null = null;

// A Collection name can hold any separator, so the parts are encoded, not joined.
function keyOf(t: RulesTarget): string {
  return JSON.stringify([t.connectionId, t.dbName, t.collection]);
}

function put(entry: Entry, snapshot: CollectionRules): void {
  entry.snapshot = snapshot;
  for (const l of entry.listeners) l();
}

// Always asks main: a read already in flight may predate the change that made the caller ask.
async function read(entry: Entry): Promise<void> {
  const mine = Symbol('read');
  entry.newest = mine;
  put(entry, { ...entry.snapshot, loading: true, error: null });
  let next: CollectionRules;
  try {
    // `effective` makes every row an `EffectiveReferenceRule`; the bridge types it as the base rule.
    const rows = (await api.refs.list({ ...entry.target, effective: true })) as EffectiveReferenceRule[];
    next = { rules: rows.filter((r) => r.enabled), loaded: true, loading: false, error: null };
  } catch (err) {
    next = { rules: [], loaded: true, loading: false, error: isIpcError(err) ? err.message : String(err) };
  }
  if (entry.newest === mine) put(entry, next);
}

export function getRulesSnapshot(target: RulesTarget): CollectionRules {
  return entries.get(keyOf(target))?.snapshot ?? UNREAD;
}

/** Reads the Collection's rules again for everyone reading them; nothing when nobody is. */
export async function refreshRules(target: RulesTarget): Promise<void> {
  const entry = entries.get(keyOf(target));
  if (entry) await read(entry);
}

/** Starts reading a Collection's rules for one reader. Returns the stop. */
export function subscribeRules(target: RulesTarget, listener: () => void): () => void {
  const key = keyOf(target);
  let entry = entries.get(key);
  if (!entry) {
    entry = { target, snapshot: UNREAD, listeners: new Set(), newest: null };
    entries.set(key, entry);
  }
  const mine = entry;
  mine.listeners.add(listener);
  detach ??= onFamilyChanged(() => {
    for (const e of entries.values()) void read(e);
  });
  // A later reader takes the copy, or the read, that is already there. A failed one is worth another try.
  if (mine.newest === null || mine.snapshot.error !== null) void read(mine);
  return () => {
    mine.listeners.delete(listener);
    if (mine.listeners.size > 0 || entries.get(key) !== mine) return;
    entries.delete(key);
    if (entries.size === 0) {
      detach?.();
      detach = null;
    }
  };
}
