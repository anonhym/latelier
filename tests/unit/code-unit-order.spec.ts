import { describe, it, expect } from 'vitest';
import { compareCodeUnits } from '../../src/utils/codeUnitOrder';

describe('compareCodeUnits', () => {
  it('orders by code unit, not by locale: a capital before a lower-case letter, a hyphen before a digit', () => {
    expect(['a1', 'B1', 'c1', 'c-9', 'É', 'z'].sort(compareCodeUnits)).toEqual(['B1', 'a1', 'c-9', 'c1', 'z', 'É']);
  });

  it('answers -1, 1 and 0', () => {
    expect(compareCodeUnits('a', 'b')).toBe(-1);
    expect(compareCodeUnits('b', 'a')).toBe(1);
    expect(compareCodeUnits('a', 'a')).toBe(0);
    expect(compareCodeUnits('', 'a')).toBe(-1);
    expect(compareCodeUnits('ab', 'a')).toBe(1);
  });
});
