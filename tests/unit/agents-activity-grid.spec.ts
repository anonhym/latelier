// X30 §19.6: when the All activity grid reads older rows, and how tall a list that sizes itself to its rows is.
import { describe, expect, it } from 'vitest';
import { MAX_LIST_HEIGHT, NEAR_END_ROWS, ROW_HEIGHT, nearEnd, selfSizedHeight, shouldLoadOlder } from '../../src/features/agents/activityGrid';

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
  it('is as tall as the collapsed rows, up to the cap', () => {
    expect(ROW_HEIGHT).toBe(34);
    expect(selfSizedHeight(0, false)).toBe(0);
    expect(selfSizedHeight(3, false)).toBe(3 * ROW_HEIGHT);
    expect(selfSizedHeight(1000, false)).toBe(MAX_LIST_HEIGHT);
    expect(selfSizedHeight(MAX_LIST_HEIGHT / ROW_HEIGHT, false)).toBeLessThanOrEqual(MAX_LIST_HEIGHT);
  });

  it('takes the whole of the cap while a row is held open, whatever the rows', () => {
    expect(selfSizedHeight(1, true)).toBe(MAX_LIST_HEIGHT);
    expect(selfSizedHeight(0, true)).toBe(MAX_LIST_HEIGHT);
  });
});
