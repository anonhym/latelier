// The sampled values of each tab's last schema sample (W16 §17). Outside the
// view so they survive a view or tab switch, and outside the tab state so they
// are never written to disk. `ranAt` ties them to the sample on screen.
import React from 'react';
import { api } from '../../api/atelier';
import type { FieldValues } from './schemaValues';

interface Sample {
  connectionId: string;
  ranAt: string;
  values: ReadonlyMap<string, FieldValues>;
}

const samples = new Map<string, Sample>();
// Samples still being read, by tab. A drop removes the entry, so a late answer is not kept.
const pending = new Map<string, { connectionId: string }>();
// The newest sample each tab asked for: an older one that answers after it is void.
const newest = new Map<string, object>();
const listeners = new Set<() => void>();
let detach: (() => void) | undefined;

function emit(): void {
  for (const l of listeners) l();
}

function dropWhere(gone: (tabId: string, sample: { connectionId: string }) => boolean): void {
  let dropped = false;
  for (const [tabId, sample] of pending) {
    if (gone(tabId, sample)) pending.delete(tabId);
  }
  for (const [tabId, sample] of samples) {
    if (!gone(tabId, sample)) continue;
    samples.delete(tabId);
    dropped = true;
  }
  if (dropped) emit();
}

export interface SchemaSample {
  /** False once the tab asked for a newer sample: this one's answer is to be ignored. */
  isNewest: () => boolean;
  /** Keeps the values, unless the tab closed, the Connection went or a newer sample started. */
  keep: (ranAt: string, values: ReadonlyMap<string, FieldValues>) => void;
}

/** Announces a sample about to be read. */
export function startSchemaSample(tabId: string, connectionId: string): SchemaSample {
  // One subscription for the app's life: a Connection can drop while no schema is on screen.
  detach ??= api.mongo.onStatus(({ id, status }) => {
    if (status === 'disconnected' || status === 'error') dropWhere((_, s) => s.connectionId === id);
  });
  const ticket = { connectionId };
  pending.set(tabId, ticket);
  newest.set(tabId, ticket);
  return {
    isNewest: () => newest.get(tabId) === ticket,
    keep: (ranAt, values) => {
      if (pending.get(tabId) !== ticket) return;
      pending.delete(tabId);
      samples.set(tabId, { connectionId, ranAt, values });
      emit();
    },
  };
}

export function dropSchemaValues(tabId: string): void {
  dropWhere((id) => id === tabId);
}

/** Drops the values of every tab that is no longer open. */
export function retainSchemaValues(openTabIds: Iterable<string>): void {
  const open = new Set(openTabIds);
  dropWhere((id) => !open.has(id));
}

export function resetSchemaValues(): void {
  detach?.();
  detach = undefined;
  samples.clear();
  pending.clear();
  newest.clear();
  listeners.clear();
}

export function getSchemaValues(tabId: string, ranAt: string | undefined): ReadonlyMap<string, FieldValues> | undefined {
  const sample = samples.get(tabId);
  return sample?.ranAt === ranAt ? sample?.values : undefined;
}

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};

export function useSchemaValues(tabId: string, ranAt: string | undefined) {
  return React.useSyncExternalStore(subscribe, () => getSchemaValues(tabId, ranAt));
}
