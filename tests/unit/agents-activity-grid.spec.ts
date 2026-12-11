// X30 §19.6: when the All activity grid reads older rows, and how tall a list that sizes itself to its rows is.
import { describe, expect, it } from 'vitest';
import { MAX_LIST_HEIGHT, NEAR_END_ROWS, ROW_HEIGHT, nearEnd, prependedCount, rowIndexOf, selfSizedHeight, shouldLoadOlder } from '../../src/features/agents/activityGrid';

describe('nearEnd', () => {
  it('is true from ten rows before the last one, and false before that', () => {
    expect(NEAR_END_ROWS).toBe(10);
    expect(nearEnd(99, 100)).toBe(true);
    expect(nearEnd(89, 100)).toBe(true);
    expect(nearEnd(88, 100)).toBe(false);
    expect(nearEnd(0, 100)).toBe(false);
  });

  it('is false for no rows, and true for a short list whose every row is rendered', () => {
    expect(nearEnd(0, 0)).toBe(false);
    expect(nearEnd(-1, 0)).toBe(false);
    expect(nearEnd(0, 1)).toBe(true);
    expect(nearEnd(5, 11)).toBe(true);
  });
});

describe('shouldLoadOlder', () => {
  it('asks when the end is near, the log has older rows and no ask is out for this many rows', () => {
    expect(shouldLoadOlder(95, 100, false, 50)).toBe(true);
    expect(shouldLoadOlder(95, 100, false, -1)).toBe(true);
  });

  it('does not ask twice for the same row count, so a read that brings nothing new does not loop', () => {
    expect(shouldLoadOlder(95, 100, false, 100)).toBe(false);
  });

  it('does not ask once the log has no older rows, or while the end is far', () => {
    expect(shouldLoadOlder(95, 100, true, 50)).toBe(false);
    expect(shouldLoadOlder(10, 100, false, 50)).toBe(false);
  });
});

describe('selfSizedHeight', () => {
  const collapsed = () => ROW_HEIGHT;

  it('is as tall as the collapsed rows, up to the cap', () => {
    expect(ROW_HEIGHT).toBe(34);
    expect(selfSizedHeight(0, collapsed)).toBe(0);
    expect(selfSizedHeight(3, collapsed)).toBe(3 * ROW_HEIGHT);
    expect(selfSizedHeight(1000, collapsed)).toBe(MAX_LIST_HEIGHT);
  });

  it('is as tall as the rows measured: an open row of 180 px adds that, not the cap', () => {
    const heights = [34, 180, 34];
    expect(selfSizedHeight(3, (i) => heights[i]!)).toBe(248);
    expect(selfSizedHeight(2, (i) => heights[i]!)).toBe(214);
  });

  it('stops at the cap for a row taller than it, and reads no more rows than it needs', () => {
    expect(selfSizedHeight(2, (i) => (i === 0 ? 900 : 34))).toBe(MAX_LIST_HEIGHT);
    const asked: number[] = [];
    selfSizedHeight(10_000, (i) => {
      asked.push(i);
      return ROW_HEIGHT;
    });
    expect(asked.length).toBe(Math.ceil(MAX_LIST_HEIGHT / ROW_HEIGHT));
  });

  it('is exactly the cap when the rows add up to it', () => {
    expect(selfSizedHeight(4, () => MAX_LIST_HEIGHT / 4)).toBe(MAX_LIST_HEIGHT);
  });
});

describe('rowIndexOf', () => {
  const rows = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];

  it('finds the row of a call id', () => {
    expect(rowIndexOf(rows, 'a')).toBe(0);
    expect(rowIndexOf(rows, 'c')).toBe(2);
  });

  it('is -1 for an id no row has, for no id, and for no rows', () => {
    expect(rowIndexOf(rows, 'z')).toBe(-1);
    expect(rowIndexOf(rows, null)).toBe(-1);
    expect(rowIndexOf([], 'a')).toBe(-1);
  });
});

describe('prependedCount', () => {
  const rows = [{ id: 'n2' }, { id: 'n1' }, { id: 'a' }, { id: 'b' }];

  it('counts the rows above the one that was first', () => {
    expect(prependedCount('a', rows)).toBe(2);
    expect(prependedCount('n2', rows)).toBe(0);
  });

  it('is 0 when the first row is gone, when there was none, and for no rows', () => {
    expect(prependedCount('gone', rows)).toBe(0);
    expect(prependedCount(null, rows)).toBe(0);
    expect(prependedCount('a', [])).toBe(0);
  });
});
