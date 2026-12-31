import { useSyncExternalStore } from 'react';

/**
 * The script runs in flight, by tab, each with the token that cancels it. A
 * store rather than component state: one ScriptTab serves every script tab and
 * unmounts for a collection tab, so state of its own would show one tab's run
 * on another, or forget it along with the way to cancel it.
 */
const runs = new Map<string, string>();
const listeners = new Set<() => void>();

function emit(): void {
  for (const l of listeners) l();
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

/** Records tab `tabId`'s run and returns its cancel token; null when one is already in flight. */
export function startScriptRun(tabId: string): string | null {
  if (runs.has(tabId)) return null;
  const token = crypto.randomUUID();
  runs.set(tabId, token);
  emit();
  return token;
}

export function endScriptRun(tabId: string): void {
  runs.delete(tabId);
  emit();
}

/** The token of tab `tabId`'s run, or null while it has none. */
export function scriptRunToken(tabId: string): string | null {
  return runs.get(tabId) ?? null;
}

export function useScriptRunning(tabId: string): boolean {
  return useSyncExternalStore(subscribe, () => runs.has(tabId));
}

/** Test-only. */
export function _resetScriptRunsForTests(): void {
  runs.clear();
}
