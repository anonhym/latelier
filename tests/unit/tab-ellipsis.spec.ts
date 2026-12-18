import { describe, expect, it } from 'vitest';
import { TAB_LABEL_MAX_CHARS, middleEllipsis } from '../../src/pages/Workspace/tabEllipsis';

describe('middleEllipsis', () => {
  it('returns a text that fits as it is', () => {
    expect(middleEllipsis('orders', 24)).toBe('orders');
    expect(middleEllipsis('abcde', 5)).toBe('abcde');
    expect(middleEllipsis('', 5)).toBe('');
  });

  it('cuts one character over the limit down to exactly max, keeping both ends', () => {
    expect(middleEllipsis('abcdef', 5)).toBe('ab…ef');
  });

  it('keeps the start and the end of a long name', () => {
    expect(middleEllipsis('audit_events_2026_partitioned_by_day', TAB_LABEL_MAX_CHARS)).toBe('audit_events…oned_by_day');
  });

  it('gives the extra character to the start when the kept count is odd', () => {
    // max 6 keeps 5 characters around the ellipsis: 3 then 2.
    expect(middleEllipsis('abcdefghij', 6)).toBe('abc…ij');
    // max 5 keeps 4: 2 then 2.
    expect(middleEllipsis('abcdefghij', 5)).toBe('ab…ij');
  });

  it('counts code points, so a surrogate pair is never split', () => {
    const out = middleEllipsis('😀😀😀😀😀😀😀😀', 5);
    expect(out).toBe('😀😀…😀😀');
    expect(middleEllipsis('😀😀😀', 3)).toBe('😀😀😀');
  });

  it('refuses a max that leaves no room for both ends', () => {
    expect(() => middleEllipsis('abcdef', 2)).toThrow(/at least 3, got 2/);
    expect(() => middleEllipsis('abcdef', 2)).toThrow(RangeError);
    expect(() => middleEllipsis('abcdef', 4.5)).toThrow(RangeError);
    expect(() => middleEllipsis('abcdef', Number.NaN)).toThrow(RangeError);
  });

  it('is exactly three characters at the smallest max', () => {
    expect(middleEllipsis('abcdef', 3)).toBe('a…f');
  });
});
