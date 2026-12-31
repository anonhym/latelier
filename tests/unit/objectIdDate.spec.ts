import { describe, it, expect } from 'vitest';
import { objectIdTimestamp } from '../../src/pages/Workspace/objectIdDate';

describe('objectIdTimestamp', () => {
  it('reads the first four bytes as seconds since the epoch', () => {
    expect(objectIdTimestamp('507f1f77bcf86cd799439011')?.toISOString()).toBe('2012-10-17T21:13:27.000Z');
  });

  it('accepts upper-case hex', () => {
    expect(objectIdTimestamp('507F1F77BCF86CD799439011')?.getTime()).toBe(0x507f1f77 * 1000);
  });

  it('is the epoch for a zero timestamp and the 32-bit maximum for ffffffff', () => {
    expect(objectIdTimestamp('000000000000000000000000')?.getTime()).toBe(0);
    expect(objectIdTimestamp('ffffffffffffffffffffffff')?.getTime()).toBe(0xffffffff * 1000);
  });

  it.each([
    ['empty', ''],
    ['too short', '507f1f77bcf86cd79943901'],
    ['too long', '507f1f77bcf86cd7994390111'],
    ['not hex', '507f1f77bcf86cd79943901g'],
    ['padded', ' 507f1f77bcf86cd799439011'],
    ['newline-terminated', '507f1f77bcf86cd799439011\n'],
  ])('is null for %s', (_label, text) => {
    expect(objectIdTimestamp(text)).toBeNull();
  });
});
