import { useSyncExternalStore } from 'react';
import type { FieldRef, RulePair } from '../utils/referenceDiscovery';
import { nextPaste } from './pasteClock';

/** Mirrors the `refs.discovery.never` entry in `electron/ipc/prefKeys.ts`. */
export const DISCOVERY_NEVER_PREF_KEY = 'refs.discovery.never';

/**
 * A paste of a copied value waiting for the tab's next Run. Renderer memory
 * only: it holds the copied values, which are dropped with it.
 */
export interface PendingDiscovery {
  /** The Copy Origin's field, in its own Collection. */
  origin: FieldRef;
  /** Which copy it was, so Not now can mean this copy only. */
  seq: number;
  /** The copied values the paste carried. */
  values: string[];
}

/** What the strip offers. It holds names only, never a copied value. */
export interface ReferenceSuggestion {
  pair: RulePair;
  /** `pairKey` of `pair`. */
  key: string;
  /** The copy it came from: Not now declines the pair for this copy only. */
  seq: number;
  /** The Connection the rule would be created on. */
  connectionId: string;
  /** The Connection's Family, resolved when the suggestion was made; null when it has none. */
  family: { id: string; name: string } | null;
}

// `paste` is the paste's number (`pasteClock`), not the copy's `seq`: one copy can be pasted twice.
const pending = new Map<string, { discovery: PendingDiscovery; paste: number }>();
const suggestions = new Map<string, ReferenceSuggestion>();
// A suggestion is made after several reads, so it can arrive once its tab is gone. Tab ids are never reused.
const closedTabs = new Set<string>();
// Not now: pair keys declined for one copy. Forgotten as soon as another copy is the subject.
let declinedSeq = -1;
const declinedKeys = new Set<string>();
const listeners = new Set<() => void>();

function emit(): void {
  for (const l of listeners) l();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The tab pasted a copied value; the next Run looks for it. A later paste replaces this one. */
export function armDiscovery(tabId: string, discovery: PendingDiscovery): void {
  if (closedTabs.has(tabId)) return;
  pending.set(tabId, { discovery, paste: nextPaste() });
}

/**
 * Take the tab's pending discovery for a finished Run: it is gone once taken,
 * whatever the Run finds. `pasteAtStart` is `latestPaste()` as the Run started:
 * a discovery from a later paste stays for the next Run.
 */
export function takePendingDiscovery(tabId: string, pasteAtStart: number): PendingDiscovery | undefined {
  const found = pending.get(tabId);
  if (found === undefined || found.paste > pasteAtStart) return undefined;
  pending.delete(tabId);
  return found.discovery;
}

/** Offer `suggestion` on the tab, replacing any other. */
export function showSuggestion(tabId: string, suggestion: ReferenceSuggestion): void {
  if (closedTabs.has(tabId)) return;
  suggestions.set(tabId, suggestion);
  emit();
}

/** The strip goes: Save, Not now or Never. */
export function clearSuggestion(tabId: string): void {
  if (suggestions.delete(tabId)) emit();
}

/** The tab closed: its pending paste and its suggestion go, and a suggestion still on its way is dropped. */
export function forgetDiscovery(tabId: string): void {
  closedTabs.add(tabId);
  pending.delete(tabId);
  clearSuggestion(tabId);
}

/** Not now: `key` is not offered again for the copy `seq`. */
export function declineForCopy(seq: number, key: string): void {
  if (seq !== declinedSeq) {
    declinedKeys.clear();
    declinedSeq = seq;
  }
  declinedKeys.add(key);
}

export function isDeclinedForCopy(seq: number, key: string): boolean {
  return seq === declinedSeq && declinedKeys.has(key);
}

export function getReferenceSuggestion(tabId: string): ReferenceSuggestion | undefined {
  return suggestions.get(tabId);
}

/** The suggestion `tabId` is showing, if any. */
export function useReferenceSuggestion(tabId: string): ReferenceSuggestion | undefined {
  return useSyncExternalStore(subscribe, () => suggestions.get(tabId));
}

/** Test hook: forget everything. */
export function resetReferenceDiscovery(): void {
  pending.clear();
  suggestions.clear();
  closedTabs.clear();
  declinedKeys.clear();
  declinedSeq = -1;
  emit();
}
