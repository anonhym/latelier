import { describe, expect, it } from 'vitest';
import type { LiveBatch, LiveChange, LiveEnd, LiveOp } from '@shared/types';
import { prefSetSchema } from '../../electron/ipc/prefKeys';
import {
  cleared,
  DEFAULT_LIVE_CAP,
  EMPTY_FEED,
  endedText,
  failed,
  LIVE_CAP_OPTIONS,
  LIVE_OPS,
  paused,
  received,
  resumed,
  started,
  starting,
  statusLine,
  stopped,
  trimmed,
  updateSummary,
  type LiveFeed,
} from '../../src/pages/Workspace/Live/liveFeed';

const AT = '2027-01-01T17:01:00.000Z';
const clock = (iso: string) => iso.slice(11, 16);
const change = (seq: number, op: LiveOp = 'insert'): LiveChange => ({ seq, op, at: AT, idJson: String(seq) });
const batch = (seqs: number[], over: Partial<LiveBatch> = {}): LiveBatch => ({
  streamId: 's1',
  changes: seqs.map((s) => change(s)),
  skipped: 0,
  ...over,
});
const seqs = (list: readonly { seq: number }[]) => list.map((c) => c.seq);
const running = (): LiveFeed => started(starting(EMPTY_FEED, 's1', ''), 's1', AT);

describe('the Live feed (W21 §2)', () => {
  it('starts, listens, and puts the newest change first', () => {
    const first = starting(EMPTY_FEED, 's1', '{"a":1}');
    expect(first).toMatchObject({ status: 'starting', streamId: 's1', filter: '{"a":1}', since: null });
    let feed = started(first, 's1', AT);
    expect(feed).toMatchObject({ status: 'running', since: AT });
    feed = received(feed, batch([1, 2]), 10, AT);
    feed = received(feed, batch([3], { skipped: 4 }), 10, AT);
    expect(seqs(feed.changes)).toEqual([3, 2, 1]);
    expect(feed.changes[0]!.key).toBe('s1:3');
    expect(feed).toMatchObject({ received: 3, skipped: 4, waiting: [], ended: null });
  });

  it('takes a change that arrives before the answer to Start', () => {
    const early = received(starting(EMPTY_FEED, 's1', ''), batch([1]), 10, AT);
    expect(started(early, 's1', AT)).toMatchObject({ status: 'running', received: 1 });
  });

  it('ignores a batch, an answer or a failure of a stream it no longer has', () => {
    const feed = running();
    expect(received(feed, batch([1], { streamId: 'old' }), 10, AT)).toBe(feed);
    expect(started(feed, 'old', AT)).toBe(feed);
    expect(failed(feed, 'old', { kind: 'other', message: 'x' })).toBe(feed);
    const next = starting(feed, 's2', '');
    expect(started(next, 's1', AT)).toBe(next);
    const idle = stopped(starting(EMPTY_FEED, 's1', ''), 10);
    expect(started(idle, 's1', AT)).toBe(idle);
    // An answer that lands twice does not move the start time.
    expect(started(feed, 's1', 'later')).toBe(feed);
  });

  it('never keeps more than the cap, shown or waiting, and still counts them all', () => {
    let feed = received(running(), batch([1, 2, 3]), 2, AT);
    expect(seqs(feed.changes)).toEqual([3, 2]);
    feed = received(paused(feed), batch([4, 5, 6]), 2, AT);
    expect(seqs(feed.changes)).toEqual([3, 2]);
    expect(seqs(feed.waiting)).toEqual([6, 5]);
    expect(feed.received).toBe(6);
    feed = resumed(feed, 3);
    expect(feed.status).toBe('running');
    expect(seqs(feed.changes)).toEqual([6, 5, 3]);
    expect(feed.waiting).toEqual([]);
  });

  it('pauses only what runs', () => {
    expect(paused(EMPTY_FEED)).toBe(EMPTY_FEED);
    const first = starting(EMPTY_FEED, 's1', '');
    expect(paused(first)).toBe(first);
  });

  it('keeps what was shown and what waited on Stop, on a new filter and when the stream ends', () => {
    const held = received(paused(received(running(), batch([1]), 10, AT)), batch([2]), 10, AT);
    expect(stopped(held, 10)).toMatchObject({ status: 'idle', streamId: null, waiting: [] });
    expect(seqs(stopped(held, 10).changes)).toEqual([2, 1]);

    const again = starting({ ...held, ended: { reason: 'error', at: AT }, failure: { kind: 'other', message: 'x' } }, 's2', '{}');
    expect(again).toMatchObject({ status: 'starting', streamId: 's2', ended: null, failure: null, since: null });
    expect(seqs(again.changes)).toEqual([2, 1]);

    const over = received(held, batch([3], { end: { reason: 'dropped' } }), 10, AT);
    expect(over).toMatchObject({ status: 'idle', streamId: null, ended: { reason: 'dropped', at: AT }, waiting: [] });
    expect(seqs(over.changes)).toEqual([3, 2, 1]);
  });

  it('keeps the changes of an earlier run when a Start fails', () => {
    const before = stopped(received(running(), batch([1]), 10, AT), 10);
    const after = failed(starting(before, 's2', ''), 's2', { kind: 'standalone', message: 'x' });
    expect(after).toMatchObject({ status: 'idle', streamId: null, failure: { kind: 'standalone' } });
    expect(seqs(after.changes)).toEqual([1]);
  });

  it('clears without stopping', () => {
    const feed = cleared(received(running(), batch([1], { skipped: 2 }), 10, AT));
    expect(feed).toMatchObject({ status: 'running', streamId: 's1', since: AT, changes: [], waiting: [], received: 0, skipped: 0 });
    expect(cleared({ ...EMPTY_FEED, ended: { reason: 'dropped', at: AT } }).ended).toBeNull();
  });

  it('trims to a lower cap, and leaves a feed under it alone', () => {
    const feed = received(running(), batch([1, 2, 3]), 10, AT);
    expect(trimmed(feed, 3)).toBe(feed);
    expect(seqs(trimmed(feed, 2).changes)).toEqual([3, 2]);
    const waiting = received(paused(running()), batch([1, 2, 3]), 10, AT);
    expect(seqs(trimmed(waiting, 1).waiting)).toEqual([3]);
  });
});

describe('what the Live view says', () => {
  it('states where the stream is', () => {
    expect(statusLine(EMPTY_FEED, [], clock)).toBe('Not listening');
    expect(statusLine(starting(EMPTY_FEED, 's1', ''), [], clock)).toBe('Starting…');
    expect(statusLine(running(), [], clock)).toBe('Listening since 17:01 · 0 changes');
    expect(statusLine(received(running(), batch([1]), 10, AT), [], clock)).toBe('Listening since 17:01 · 1 change');
    expect(statusLine({ ...EMPTY_FEED, received: 1234 }, [], clock)).toBe('Not listening · 1,234 changes');
    const waiting = received(paused(running()), batch([], { changes: [change(1), change(2, 'delete')] }), 10, AT);
    expect(statusLine(waiting, [], clock)).toBe('Paused · 2 new changes waiting');
    expect(statusLine(waiting, ['delete'], clock)).toBe('Paused · 1 new change waiting');
  });

  it('says why a stream ended by itself', () => {
    const text = (end: LiveEnd) => endedText({ ...EMPTY_FEED, ended: { ...end, at: AT } }, clock);
    expect(endedText(EMPTY_FEED, clock)).toBeNull();
    expect(text({ reason: 'disconnected' })).toBe('The connection closed at 17:01, so Live stopped. Changes since then are not shown.');
    expect(text({ reason: 'dropped' })).toBe('The collection was dropped at 17:01, so Live stopped.');
    expect(text({ reason: 'renamed' })).toBe('The collection was renamed at 17:01, so Live stopped.');
    expect(text({ reason: 'error', message: 'boom' })).toBe('Live stopped at 17:01: boom');
    expect(text({ reason: 'error' })).toBe('Live stopped at 17:01: the server ended it');
  });

  it('sums up an update', () => {
    expect(updateSummary(['a', 'b.c'], ['d'], ['e'])).toBe('set a, b.c · removed d · shortened e');
    expect(updateSummary([], ['d', 'f'], [])).toBe('removed d, f');
    expect(updateSummary([], [], ['e', 'g'])).toBe('shortened e, g');
    expect(updateSummary([], [], [])).toBe('no field changed');
  });
});

it('offers the same numbers of changes to keep as main accepts', () => {
  const accepted = (n: number) => prefSetSchema('ui.live.maxChanges')!.safeParse(n).success;
  expect(LIVE_CAP_OPTIONS).toEqual([200, 1000, 5000]);
  expect(LIVE_CAP_OPTIONS.every(accepted)).toBe(true);
  expect(accepted(300)).toBe(false);
  expect(LIVE_CAP_OPTIONS).toContain(DEFAULT_LIVE_CAP);
  expect(LIVE_OPS).toEqual(['insert', 'update', 'replace', 'delete']);
});
