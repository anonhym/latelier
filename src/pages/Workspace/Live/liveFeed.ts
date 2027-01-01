import type { LiveBatch, LiveChange, LiveEnd, LiveOp } from '@shared/types';

export const LIVE_OPS: readonly LiveOp[] = ['insert', 'update', 'replace', 'delete'];

/** Live changes kept (W21 §2.2), the choices Settings offers. */
export const LIVE_CAP_OPTIONS: readonly number[] = [200, 1000, 5000];
export const DEFAULT_LIVE_CAP = 1000;

export type FeedChange = LiveChange & {
  /** Unique over every stream the feed has had. */
  key: string;
};

export interface LiveFailure {
  kind: 'standalone' | 'not-a-collection' | 'permission' | 'other';
  message: string;
}

/** One tab's Live feed. Every list is newest first. */
export interface LiveFeed {
  status: 'idle' | 'starting' | 'running' | 'paused';
  streamId: string | null;
  /** The text the running stream was started with, `''` for no filter. */
  filter: string;
  /** When the stream opened, ISO-8601. */
  since: string | null;
  changes: readonly FeedChange[];
  /** What came in behind a pause. */
  waiting: readonly FeedChange[];
  /** Changes received since the feed was last empty, the ones it no longer keeps included. */
  received: number;
  /** Changes main dropped because they came too fast to show. */
  skipped: number;
  /** Why the last stream ended, when the user did not stop it. */
  ended: (LiveEnd & { at: string }) | null;
  failure: LiveFailure | null;
}

export const EMPTY_FEED: LiveFeed = Object.freeze({
  status: 'idle',
  streamId: null,
  filter: '',
  since: null,
  changes: [],
  waiting: [],
  received: 0,
  skipped: 0,
  ended: null,
  failure: null,
});

/** A Start, or a new filter while running: the changes already shown stay. */
export function starting(feed: LiveFeed, streamId: string, filter: string): LiveFeed {
  return { ...resumed(feed, Infinity), status: 'starting', streamId, filter, since: null, ended: null, failure: null };
}

export function started(feed: LiveFeed, streamId: string, at: string): LiveFeed {
  // A Stop, a later Start or an end that overtook this answer wins.
  if (feed.streamId !== streamId || feed.status !== 'starting') return feed;
  return { ...feed, status: 'running', since: at };
}

export function failed(feed: LiveFeed, streamId: string, failure: LiveFailure): LiveFeed {
  if (feed.streamId !== streamId) return feed;
  return { ...feed, status: 'idle', streamId: null, failure };
}

export function received(feed: LiveFeed, batch: LiveBatch, cap: number, at: string): LiveFeed {
  if (feed.streamId !== batch.streamId) return feed;
  const fresh = batch.changes.map((c): FeedChange => ({ ...c, key: `${batch.streamId}:${c.seq}` })).reverse();
  const paused = feed.status === 'paused';
  const next: LiveFeed = {
    ...feed,
    changes: paused ? feed.changes : [...fresh, ...feed.changes].slice(0, cap),
    waiting: paused ? [...fresh, ...feed.waiting].slice(0, cap) : feed.waiting,
    received: feed.received + fresh.length,
    skipped: feed.skipped + batch.skipped,
  };
  if (!batch.end) return next;
  // What waited behind a pause is shown: there is no Resume on a feed that ended.
  return { ...resumed(next, cap), status: 'idle', streamId: null, ended: { ...batch.end, at } };
}

export function paused(feed: LiveFeed): LiveFeed {
  return feed.status === 'running' ? { ...feed, status: 'paused' } : feed;
}

export function resumed(feed: LiveFeed, cap: number): LiveFeed {
  return {
    ...feed,
    status: feed.status === 'paused' ? 'running' : feed.status,
    changes: [...feed.waiting, ...feed.changes].slice(0, cap),
    waiting: [],
  };
}

export function stopped(feed: LiveFeed, cap: number): LiveFeed {
  return { ...resumed(feed, cap), status: 'idle', streamId: null };
}

export function cleared(feed: LiveFeed): LiveFeed {
  return { ...feed, changes: [], waiting: [], received: 0, skipped: 0, ended: null };
}

export function trimmed(feed: LiveFeed, cap: number): LiveFeed {
  if (feed.changes.length <= cap && feed.waiting.length <= cap) return feed;
  return { ...feed, changes: feed.changes.slice(0, cap), waiting: feed.waiting.slice(0, cap) };
}

const counted = (n: number, one: string): string => `${n.toLocaleString('en-US')} ${one}${n === 1 ? '' : 's'}`;

/** The line under the filter. `clock` writes an ISO time as the app shows a clock time. */
export function statusLine(feed: LiveFeed, hidden: readonly LiveOp[], clock: (iso: string) => string): string {
  const total = counted(feed.received, 'change');
  switch (feed.status) {
    case 'starting':
      return 'Starting…';
    case 'paused': {
      const waiting = feed.waiting.filter((c) => !hidden.includes(c.op)).length;
      return `Paused · ${counted(waiting, 'new change')} waiting`;
    }
    case 'running':
      return `Listening since ${clock(feed.since!)} · ${total}`;
    case 'idle':
      return feed.received === 0 ? 'Not listening' : `Not listening · ${total}`;
  }
}

/** Why a stream ended by itself, or null. */
export function endedText(feed: LiveFeed, clock: (iso: string) => string): string | null {
  if (!feed.ended) return null;
  const at = clock(feed.ended.at);
  switch (feed.ended.reason) {
    case 'disconnected':
      return `The connection closed at ${at}, so Live stopped. Changes since then are not shown.`;
    case 'dropped':
      return `The collection was dropped at ${at}, so Live stopped.`;
    case 'renamed':
      return `The collection was renamed at ${at}, so Live stopped.`;
    case 'error':
      return `Live stopped at ${at}: ${feed.ended.message ?? 'the server ended it'}`;
  }
}

/** What an update did, in one line. */
export function updateSummary(set: readonly string[], removed: readonly string[], shortened: readonly string[]): string {
  const parts = [
    set.length > 0 && `set ${set.join(', ')}`,
    removed.length > 0 && `removed ${removed.join(', ')}`,
    shortened.length > 0 && `shortened ${shortened.join(', ')}`,
  ].filter((p): p is string => typeof p === 'string');
  return parts.length > 0 ? parts.join(' · ') : 'no field changed';
}
