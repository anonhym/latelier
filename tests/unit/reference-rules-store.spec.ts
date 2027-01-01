import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EffectiveReferenceRule } from '@shared/types';
import { notifyReferenceRulesChanged } from '../../src/features/connections/familyChanged';
import { getRulesSnapshot, subscribeRules, type RulesTarget } from '../../src/features/references/referenceRulesStore';

const ORDERS: RulesTarget = { connectionId: 'c1', dbName: 'shop', collection: 'orders' };
const USERS: RulesTarget = { ...ORDERS, collection: 'users' };

function rule(id: string, enabled = true): EffectiveReferenceRule {
  return {
    id,
    owner: { connectionId: 'c1' },
    origin: 'local',
    sourceDb: 'shop',
    sourceCollection: 'orders',
    sourceField: id,
    targetDb: 'shop',
    targetCollection: 'users',
    targetField: '_id',
    projection: [],
    enabled,
    createdAt: '2026-12-17T00:00:00.000Z',
    updatedAt: '2026-12-17T00:00:00.000Z',
  };
}

interface Read {
  input: unknown;
  answer: (rows: EffectiveReferenceRule[]) => void;
  fail: (err: unknown) => void;
}

const flush = () => new Promise<void>((r) => setTimeout(r, 0));
const ids = (t: RulesTarget) => getRulesSnapshot(t).rules.map((r) => r.id);

describe('referenceRulesStore', () => {
  let reads: Read[];
  let stops: Array<() => void>;

  function subscribe(target: RulesTarget, listener: () => void = () => undefined): () => void {
    const stop = subscribeRules(target, listener);
    stops.push(stop);
    return stop;
  }

  beforeEach(() => {
    reads = [];
    stops = [];
    (globalThis as unknown as { window: unknown }).window = {
      atelier: {
        refs: {
          list: (input: unknown) =>
            new Promise((resolve, reject) => {
              reads.push({ input, answer: resolve, fail: reject });
            }),
        },
      },
    };
  });

  afterEach(() => {
    for (const stop of stops) stop();
    delete (globalThis as unknown as { window?: unknown }).window;
  });

  it('tells its readers that a later read started, but not the first one, which they already see as loading', async () => {
    const listener = vi.fn();
    subscribe(ORDERS, listener);
    expect(listener).not.toHaveBeenCalled();
    reads[0]!.answer([]);
    await flush();
    expect(listener).toHaveBeenCalledTimes(1);

    notifyReferenceRulesChanged();
    expect(listener).toHaveBeenCalledTimes(2);
    expect(getRulesSnapshot(ORDERS)).toMatchObject({ loaded: true, loading: true });
  });

  it('joins a second reader to the read in flight, and gives a third the settled copy', async () => {
    const first = vi.fn();
    const second = vi.fn();
    subscribe(ORDERS, first);
    subscribe({ ...ORDERS }, second);
    expect(reads.map((r) => r.input)).toEqual([{ ...ORDERS, effective: true }]);
    expect(getRulesSnapshot(ORDERS)).toEqual({ rules: [], loaded: false, loading: true, error: null });
    first.mockClear();
    second.mockClear();

    reads[0]!.answer([rule('a'), rule('off', false)]);
    await flush();
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);

    subscribe(ORDERS);
    expect(reads).toHaveLength(1);
    expect(getRulesSnapshot(ORDERS)).toEqual({ rules: [rule('a')], loaded: true, loading: false, error: null });
  });

  it('keeps Collections apart, also when a separator inside a name would make them look alike', () => {
    subscribe({ connectionId: 'c1', dbName: 'a', collection: 'b:c' });
    subscribe({ connectionId: 'c1', dbName: 'a:b', collection: 'c' });
    expect(reads).toHaveLength(2);
  });

  it('says a Collection nobody has read is still to be read, with the same object each time', () => {
    expect(getRulesSnapshot(ORDERS)).toEqual({ rules: [], loaded: false, loading: true, error: null });
    expect(getRulesSnapshot(ORDERS)).toBe(getRulesSnapshot(USERS));
  });

  it('reads each Collection in use once on an announced change, keeping its rules meanwhile', async () => {
    subscribe(ORDERS);
    subscribe(ORDERS);
    subscribe(USERS);
    reads[0]!.answer([rule('a')]);
    reads[1]!.answer([]);
    await flush();

    notifyReferenceRulesChanged();
    expect(reads.slice(2).map((r) => r.input)).toEqual([{ ...ORDERS, effective: true }, { ...USERS, effective: true }]);
    expect(getRulesSnapshot(ORDERS)).toEqual({ rules: [rule('a')], loaded: true, loading: true, error: null });
    reads[2]!.answer([rule('b')]);
    await flush();
    expect(ids(ORDERS)).toEqual(['b']);
  });

  it('starts a new read for a change during a read, and ignores the older answer', async () => {
    subscribe(ORDERS);
    notifyReferenceRulesChanged();
    expect(reads).toHaveLength(2);
    reads[1]!.answer([rule('after')]);
    await flush();
    reads[0]!.answer([rule('before')]);
    await flush();
    expect(ids(ORDERS)).toEqual(['after']);
  });

  it('keeps the copy until its last reader leaves, then asks again and ignores the old read', async () => {
    const stopFirst = subscribe(ORDERS);
    const stopSecond = subscribe(ORDERS);
    subscribe(USERS);
    stopFirst();
    notifyReferenceRulesChanged();
    // Both Collections are still read.
    expect(reads).toHaveLength(4);

    stopSecond();
    expect(getRulesSnapshot(ORDERS).loaded).toBe(false);
    notifyReferenceRulesChanged();
    // Only the one still in use.
    expect(reads.slice(4).map((r) => r.input)).toEqual([{ ...USERS, effective: true }]);

    subscribe(ORDERS);
    expect(reads).toHaveLength(6);
    reads[2]!.answer([rule('old')]);
    await flush();
    expect(getRulesSnapshot(ORDERS).loaded).toBe(false);
    reads[5]!.answer([rule('new')]);
    await flush();
    expect(ids(ORDERS)).toEqual(['new']);
  });

  it('a reader that stops twice does not end the copy of the ones after it', () => {
    const stop = subscribe(ORDERS);
    stop();
    subscribe(ORDERS);
    stop();
    notifyReferenceRulesChanged();
    expect(reads).toHaveLength(3);
  });

  it('stops listening for changes with the last reader, and listens again with the next', () => {
    const add = vi.spyOn(EventTarget.prototype, 'addEventListener');
    const remove = vi.spyOn(EventTarget.prototype, 'removeEventListener');
    const stopOrders = subscribe(ORDERS);
    const stopUsers = subscribe(USERS);
    expect(add).toHaveBeenCalledTimes(1);
    stopOrders();
    expect(remove).not.toHaveBeenCalled();
    stopUsers();
    expect(remove).toHaveBeenCalledTimes(1);

    subscribe(ORDERS);
    expect(add).toHaveBeenCalledTimes(2);
    const before = reads.length;
    notifyReferenceRulesChanged();
    expect(reads).toHaveLength(before + 1);
    add.mockRestore();
    remove.mockRestore();
  });

  it('reports a failure with no rules, and tries again for the next reader', async () => {
    subscribe(ORDERS);
    reads[0]!.answer([rule('a')]);
    await flush();
    notifyReferenceRulesChanged();
    reads[1]!.fail(new Error('gone'));
    await flush();
    expect(getRulesSnapshot(ORDERS)).toEqual({ rules: [], loaded: true, loading: false, error: 'Error: gone' });

    subscribe(ORDERS);
    expect(reads).toHaveLength(3);
    expect(getRulesSnapshot(ORDERS)).toEqual({ rules: [], loaded: true, loading: true, error: null });
    reads[2]!.answer([rule('b')]);
    await flush();
    expect(ids(ORDERS)).toEqual(['b']);
  });

  it('shows the message of an error main reported', async () => {
    subscribe(ORDERS);
    reads[0]!.fail({ code: 'SYSTEM', message: 'The store is locked' });
    await flush();
    expect(getRulesSnapshot(ORDERS).error).toBe('The store is locked');
  });
});
