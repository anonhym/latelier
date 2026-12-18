import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EffectiveNote, NotesChangedEvent } from '@shared/types';
import { notifyReferenceRulesChanged } from '../../src/features/connections/familyChanged';
import {
  getNotesSnapshot,
  refreshNotes,
  resetNotesStore,
  subscribeNotes,
} from '../../src/features/notes/notesStore';

function note(id: string, text = id): EffectiveNote {
  return {
    id,
    owner: { connectionId: 'c1' },
    dbName: 'shop',
    collection: 'orders',
    field: '',
    text,
    hidden: false,
    reviewed: true,
    authorKind: 'user',
    authorTokenId: null,
    authorName: null,
    createdAt: '2026-12-17T00:00:00.000Z',
    updatedAt: '2026-12-17T00:00:00.000Z',
    origin: 'local',
  };
}

interface Harness {
  list: ReturnType<typeof vi.fn>;
  push: (event: NotesChangedEvent) => void;
  unsubscribed: () => number;
  subscribed: () => number;
}

function install(list: (input: { connectionId: string }) => Promise<EffectiveNote[]>): Harness {
  let handler: ((event: NotesChangedEvent) => void) | null = null;
  let subs = 0;
  let unsubs = 0;
  const listFn = vi.fn(list);
  (globalThis as unknown as { window: unknown }).window = {
    atelier: {
      notes: {
        list: listFn,
        onChanged: (cb: (event: NotesChangedEvent) => void) => {
          handler = cb;
          subs += 1;
          return () => {
            unsubs += 1;
            handler = null;
          };
        },
      },
    },
  };
  return { list: listFn, push: (e) => handler?.(e), unsubscribed: () => unsubs, subscribed: () => subs };
}

const flush = () => new Promise<void>((r) => setTimeout(r, 0));

beforeEach(() => resetNotesStore());
afterEach(() => {
  resetNotesStore();
  delete (globalThis as { window?: unknown }).window;
});

describe('notes store', () => {
  it('lists a Connection once for its first reader and shares the copy with a second', async () => {
    const h = install(async () => [note('n1')]);
    const stopA = subscribeNotes('c1', () => undefined);
    const stopB = subscribeNotes('c1', () => undefined);
    await flush();
    expect(h.list).toHaveBeenCalledTimes(1);
    expect(h.list).toHaveBeenCalledWith({ connectionId: 'c1' });
    expect(getNotesSnapshot('c1')).toMatchObject({ loaded: true, loading: false, error: null });
    expect(getNotesSnapshot('c1').notes.map((n) => n.id)).toEqual(['n1']);
    stopA();
    stopB();
  });

  it('answers an unread Connection with a stable empty snapshot', () => {
    install(async () => []);
    expect(getNotesSnapshot('nope')).toBe(getNotesSnapshot('nope'));
    expect(getNotesSnapshot('nope')).toMatchObject({ notes: [], loaded: false, loading: false, error: null });
  });

  it('tells its listeners when a list starts and when it lands', async () => {
    install(async () => [note('n1')]);
    const seen: boolean[] = [];
    const stop = subscribeNotes('c1', () => seen.push(getNotesSnapshot('c1').loading));
    await flush();
    expect(seen).toContain(true);
    expect(seen[seen.length - 1]).toBe(false);
    stop();
  });

  it('lists again on a push for that Connection only', async () => {
    const h = install(async ({ connectionId }) => [note(connectionId)]);
    const stopA = subscribeNotes('c1', () => undefined);
    const stopB = subscribeNotes('c2', () => undefined);
    await flush();
    h.list.mockClear();
    h.push({ connectionId: 'c1' });
    await flush();
    expect(h.list.mock.calls.map((c) => (c[0] as { connectionId: string }).connectionId)).toEqual(['c1']);
    stopA();
    stopB();
  });

  it('ignores a push for a Connection nobody reads', async () => {
    const h = install(async () => []);
    const stop = subscribeNotes('c1', () => undefined);
    await flush();
    h.list.mockClear();
    h.push({ connectionId: 'other' });
    await flush();
    expect(h.list).not.toHaveBeenCalled();
    stop();
  });

  it.each([
    ['a Family', { familyId: 'f1' }],
    ['nothing', {}],
    ['a Connection inside a Family event', { connectionId: 'c1', familyId: 'f1' }],
  ])('lists every read Connection again on a push naming %s', async (_name, event) => {
    const h = install(async () => []);
    const stopA = subscribeNotes('c1', () => undefined);
    const stopB = subscribeNotes('c2', () => undefined);
    await flush();
    h.list.mockClear();
    h.push(event);
    await flush();
    expect(h.list.mock.calls.map((c) => (c[0] as { connectionId: string }).connectionId).sort((a, b) => a.localeCompare(b))).toEqual(['c1', 'c2']);
    stopA();
    stopB();
  });

  it('lists every read Connection again when a Family changes in the renderer', async () => {
    const h = install(async () => []);
    const stop = subscribeNotes('c1', () => undefined);
    await flush();
    h.list.mockClear();
    notifyReferenceRulesChanged();
    await flush();
    expect(h.list).toHaveBeenCalledTimes(1);
    stop();
  });

  it('lets only the newest list settle', async () => {
    const resolvers: Array<(notes: EffectiveNote[]) => void> = [];
    install(() => new Promise<EffectiveNote[]>((r) => resolvers.push(r)));
    const first = refreshNotes('c1');
    const second = refreshNotes('c1');
    resolvers[1]!([note('new')]);
    await second;
    resolvers[0]!([note('old')]);
    await first;
    expect(getNotesSnapshot('c1').notes.map((n) => n.id)).toEqual(['new']);
    expect(getNotesSnapshot('c1').loading).toBe(false);
  });

  it('keeps the last good list and says why a list failed', async () => {
    let fail = false;
    install(async () => {
      if (fail) throw { code: 'SYSTEM', message: 'disk gone' };
      return [note('kept')];
    });
    await refreshNotes('c1');
    fail = true;
    await refreshNotes('c1');
    expect(getNotesSnapshot('c1')).toMatchObject({ loaded: true, loading: false, error: 'disk gone' });
    expect(getNotesSnapshot('c1').notes.map((n) => n.id)).toEqual(['kept']);
  });

  it('listens for pushes only while something reads, and lists again for the next reader', async () => {
    const h = install(async () => []);
    const stop = subscribeNotes('c1', () => undefined);
    await flush();
    expect(h.subscribed()).toBe(1);
    stop();
    expect(h.unsubscribed()).toBe(1);
    h.list.mockClear();
    h.push({});
    await flush();
    expect(h.list).not.toHaveBeenCalled();
    const again = subscribeNotes('c1', () => undefined);
    await flush();
    expect(h.list).toHaveBeenCalledTimes(1);
    again();
  });

  it('keeps listening while one of two readers remains', async () => {
    const h = install(async () => []);
    const stopA = subscribeNotes('c1', () => undefined);
    const stopB = subscribeNotes('c1', () => undefined);
    stopA();
    expect(h.unsubscribed()).toBe(0);
    h.list.mockClear();
    h.push({ connectionId: 'c1' });
    await flush();
    expect(h.list).toHaveBeenCalledTimes(1);
    stopB();
    expect(h.unsubscribed()).toBe(1);
  });
});
