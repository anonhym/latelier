import { useSyncExternalStore } from 'react';
import type { CopySource } from '../utils/copyOrigin';
import { nextPaste } from './pasteClock';

/** Mirrors the `warnings.crossConnectionPaste` entry in `electron/ipc/prefKeys.ts`; unset means on. */
export const CROSS_PASTE_PREF_KEY = 'warnings.crossConnectionPaste';

/**
 * The Cross-Connection Paste warning each tab is showing. A module-level
 * store rather than workspace-tab state: it is never persisted, a Run settles
 * it from the runner, and `useWorkspaceTabs` is not a context the surfaces
 * could read it from.
 *
 * One warning per tab: a second Cross-Connection Paste replaces the first.
 */
export interface PasteWarning {
  /** Which query surface received the paste; a host shows only its own. */
  surface: string;
  /** Where the pasted value was copied from. */
  from: CopySource;
  /** The next Run returned no documents: the warning is stronger and stays. */
  emphasised: boolean;
  /** Which paste it is about (`pasteClock`): only a Run started after it settles the warning. */
  paste: number;
}

const warnings = new Map<string, PasteWarning>();
// The preference is read after the paste, so a warning can arrive once its tab is gone. Tab ids are never reused.
const closedTabs = new Set<string>();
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

/**
 * The tab pasted a value copied from `from` into `surface`. A caller that waits
 * before warning passes the number it took when the paste landed.
 */
export function showPasteWarning(tabId: string, surface: string, from: CopySource, paste: number = nextPaste()): void {
  if (closedTabs.has(tabId)) return;
  warnings.set(tabId, { surface, from, emphasised: false, paste });
  emit();
}

export function dismissPasteWarning(tabId: string): void {
  if (warnings.delete(tabId)) emit();
}

/** The tab closed: its warning goes, and one still on its way is dropped. */
export function forgetPasteWarning(tabId: string): void {
  closedTabs.add(tabId);
  dismissPasteWarning(tabId);
}

/**
 * A Run for `tabId` finished with `documentCount` documents. It clears the
 * warning, unless the Run came back empty: then the warning turns emphatic
 * and stays until it is dismissed. `pasteAtStart` is `latestPaste()` as the
 * Run started: a warning for a later paste waits for the next Run.
 */
export function settlePasteWarning(tabId: string, documentCount: number, pasteAtStart: number): void {
  const current = warnings.get(tabId);
  if (!current || current.emphasised || current.paste > pasteAtStart) return;
  if (documentCount > 0) {
    warnings.delete(tabId);
  } else {
    warnings.set(tabId, { ...current, emphasised: true });
  }
  emit();
}

export function getPasteWarning(tabId: string): PasteWarning | undefined {
  return warnings.get(tabId);
}

/** The warning `tabId` is showing, if any. */
export function usePasteWarning(tabId: string): PasteWarning | undefined {
  return useSyncExternalStore(subscribe, () => warnings.get(tabId));
}

/** Test hook: forget every warning. */
export function resetPasteWarnings(): void {
  warnings.clear();
  closedTabs.clear();
  emit();
}
