import { describe, it, expect } from 'vitest';
import { UndoStore, UNDO_ENTRIES_PER_CONNECTION, UNDO_MAX_TOTAL_BYTES } from '../../electron/services/UndoStore';
import { captureSize } from '../../electron/mongo/undo';

/** A capture whose image is `n` units long, sized so `bytes(n)` fits any captures adding up to `n` units. */
const UNIT = 1000;
const holding = (n: number) => ({ preImage: new Uint8Array(n * UNIT) });
const bytes = (n: number) => n * UNIT + 3 * captureSize({});

describe('UndoStore', () => {
  it('holds and returns what was put, and answers for an unknown id', () => {
    const s = new UndoStore();
    const capture = holding(1);
    s.put('a', 'c1', capture);
    expect(s.get('a')).toBe(capture);
    expect(s.has('a')).toBe(true);
    expect(s.get('nope')).toBeUndefined();
    expect(s.has('nope')).toBe(false);
  });

  it('delete removes the entry and ignores an unknown id', () => {
    const s = new UndoStore({ maxBytes: bytes(10) });
    s.put('a', 'c1', holding(5));
    s.delete('a');
    s.delete('never-held');
    expect(s.has('a')).toBe(false);
    // The freed bytes are really freed: a 10-byte entry fits beside nothing.
    s.put('b', 'c1', holding(10));
    s.put('c', 'c1', holding(1));
    expect(s.has('b')).toBe(false);
    expect(s.has('c')).toBe(true);
  });

  it('defaults to 200 entries per Connection and a 64 MiB total', () => {
    expect(UNDO_ENTRIES_PER_CONNECTION).toBe(200);
    expect(UNDO_MAX_TOTAL_BYTES).toBe(64 * 1024 * 1024);
    const s = new UndoStore();
    for (let i = 0; i < 201; i++) s.put(`e${i}`, 'c1', holding(1));
    s.put('other', 'c2', holding(1));
    expect(s.has('e0')).toBe(false);
    expect(s.has('e1')).toBe(true);
    expect(s.has('e200')).toBe(true);
    expect(s.has('other')).toBe(true);
  });

  it('evicts the oldest of the same Connection past its cap, never another Connection\'s', () => {
    const s = new UndoStore({ perConnection: 2 });
    s.put('b1', 'B', holding(1));
    s.put('a1', 'A', holding(1));
    s.put('a2', 'A', holding(1));
    s.put('a3', 'A', holding(1));
    expect(['b1', 'a1', 'a2', 'a3'].map((id) => s.has(id))).toEqual([true, false, true, true]);
  });

  it('keeps exactly the per-Connection cap, no fewer', () => {
    const s = new UndoStore({ perConnection: 3 });
    for (const id of ['1', '2', '3']) s.put(id, 'A', holding(1));
    expect(['1', '2', '3'].every((id) => s.has(id))).toBe(true);
  });

  it('evicts oldest first past the total byte cap', () => {
    const s = new UndoStore({ maxBytes: bytes(10) });
    s.put('a', 'A', holding(4));
    s.put('b', 'B', holding(4));
    expect(s.has('a') && s.has('b')).toBe(true);
    s.put('c', 'A', holding(3));
    expect(['a', 'b', 'c'].map((id) => s.has(id))).toEqual([false, true, true]);
    s.put('d', 'A', holding(6));
    expect(['b', 'c', 'd'].map((id) => s.has(id))).toEqual([false, true, true]);
  });

  it('keeps entries that add up to exactly the cap, and not one byte more', () => {
    const cap = 2 * captureSize(holding(1));
    for (const [maxBytes, keptFirst] of [[cap, true], [cap - 1, false]] as const) {
      const s = new UndoStore({ maxBytes });
      s.put('a', 'A', holding(1));
      s.put('b', 'A', holding(1));
      expect(s.has('a')).toBe(keptFirst);
    }
  });

  it('never drops the entry just added, even when it alone exceeds the byte cap', () => {
    const s = new UndoStore({ maxBytes: bytes(4) });
    s.put('a', 'A', holding(2));
    s.put('big', 'A', holding(10));
    expect(s.has('big')).toBe(true);
    expect(s.has('a')).toBe(false);
  });

  it('putting an id again replaces it without double-counting its bytes', () => {
    const s = new UndoStore({ maxBytes: bytes(10), perConnection: 1 });
    s.put('a', 'A', holding(6));
    s.put('a', 'A', holding(6));
    expect(s.has('a')).toBe(true);
    s.put('b', 'B', holding(4));
    expect(s.has('a') && s.has('b')).toBe(true);
  });
});
