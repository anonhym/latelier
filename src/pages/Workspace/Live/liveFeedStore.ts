// Each tab's Live feed (W21 §2). Outside the view so it keeps filling while
// another view or tab shows, and outside the tab state so it is never written
// to disk.
import React from 'react';
import { api, getErrorMessage } from '../../../api/atelier';
import { logFailure } from '../../../utils/rendererLog';
import {
  cleared,
  DEFAULT_LIVE_CAP,
  EMPTY_FEED,
  failed,
  LIVE_CAP_OPTIONS,
  paused,
  received,
  resumed,
  started,
  starting,
  stopped,
  trimmed,
  type LiveFailure,
  type LiveFeed,
} from './liveFeed';

/** Mirrors the key in `electron/ipc/prefKeys.ts`. */
export const LIVE_CAP_PREF_KEY = 'ui.live.maxChanges';

const feeds = new Map<string, LiveFeed>();
const listeners = new Set<() => void>();
let cap = DEFAULT_LIVE_CAP;
let detach: (() => void) | undefined;

function emit(): void {
  for (const l of listeners) l();
}

function change(tabId: string, next: (feed: LiveFeed) => LiveFeed): void {
  const feed = feeds.get(tabId) ?? EMPTY_FEED;
  const after = next(feed);
  if (after === feed) return;
  feeds.set(tabId, after);
  emit();
}

const now = (): string => new Date().toISOString();

function stopStream(streamId: string | null | undefined): void {
  if (streamId) void api.live.stop({ streamId }).catch((err: unknown) => logFailure('stopping a live tail', err));
}

function failureOf(err: unknown): LiveFailure {
  const e = err as { code?: unknown; details?: { live?: unknown } } | null;
  const message = getErrorMessage(err, 'Live could not start.');
  const live = e?.details?.live;
  if (live === 'standalone' || live === 'not-a-collection') return { kind: live, message };
  return { kind: e?.code === 'UNAUTHORIZED' ? 'permission' : 'other', message };
}

export interface LiveTarget {
  connectionId: string;
  dbName: string;
  collection: string;
}

/** Starts the tab's stream, in place of the one it has. */
export async function startLive(tabId: string, target: LiveTarget, filter: string): Promise<void> {
  // One subscription for the app's life: a feed fills while no Live view is on screen.
  detach ??= api.live.onEvent((batch) => {
    for (const [id, feed] of feeds) {
      if (feed.streamId === batch.streamId) change(id, (f) => received(f, batch, cap, now()));
    }
  });
  const streamId = crypto.randomUUID();
  stopStream(feeds.get(tabId)?.streamId);
  change(tabId, (f) => trimmed(starting(f, streamId, filter), cap));
  try {
    await api.live.start({ ...target, streamId, filter });
    change(tabId, (f) => started(f, streamId, now()));
  } catch (err) {
    // A tab closed or stopped meanwhile has no feed to tell.
    if (feeds.get(tabId)?.streamId === streamId) change(tabId, (f) => failed(f, streamId, failureOf(err)));
  }
}

export function stopLive(tabId: string): void {
  stopStream(feeds.get(tabId)?.streamId);
  change(tabId, (f) => stopped(f, cap));
}

export const pauseLive = (tabId: string): void => change(tabId, paused);
export const resumeLive = (tabId: string): void => change(tabId, (f) => resumed(f, cap));
export const clearLive = (tabId: string): void => change(tabId, cleared);

/** Ends the streams of the tabs that are gone. */
export function retainLiveFeeds(tabIds: readonly string[]): void {
  const open = new Set(tabIds);
  for (const [id, feed] of feeds) {
    if (open.has(id)) continue;
    feeds.delete(id);
    stopStream(feed.streamId);
  }
}

export function applyLiveCap(next: number): void {
  cap = next;
  for (const id of feeds.keys()) change(id, (f) => trimmed(f, cap));
  emit();
}

/** Reads the stored setting. One that is unset, or not a choice Settings offers, is the default. */
export async function loadLiveCap(): Promise<void> {
  const stored = await api.prefs.get<number>(LIVE_CAP_PREF_KEY);
  applyLiveCap(stored !== null && LIVE_CAP_OPTIONS.includes(stored) ? stored : DEFAULT_LIVE_CAP);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useLiveFeed(tabId: string): LiveFeed {
  return React.useSyncExternalStore(subscribe, () => feeds.get(tabId) ?? EMPTY_FEED);
}

export function useLiveCap(): number {
  return React.useSyncExternalStore(subscribe, () => cap);
}

/** Back to the first-launch state, for specs. */
export function resetLiveFeeds(): void {
  detach?.();
  detach = undefined;
  feeds.clear();
  listeners.clear();
  cap = DEFAULT_LIVE_CAP;
}
