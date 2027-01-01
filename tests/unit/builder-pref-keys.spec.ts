import { describe, it, expect } from 'vitest';
import { prefSetSchema } from '../../electron/ipc/prefKeys';

describe('Query Builder preference keys', () => {
  it.each(['ui.builder.autoConvert', 'ui.builder.matchEither', 'ui.builder.rankOperators'])(
    '%s takes a boolean only',
    (key) => {
      expect(prefSetSchema(key)?.safeParse(false).success).toBe(true);
      expect(prefSetSchema(key)?.safeParse('off').success).toBe(false);
    },
  );

  it('takes whole, non-negative pick counts for a bounded set of short names', () => {
    const schema = prefSetSchema('ui.builder.operatorPicks')!;
    const ok = (value: unknown) => schema.safeParse(value).success;
    expect(ok({ $eq: 0, $bitsAllClear: 12 })).toBe(true);
    expect(ok({ $eq: -1 })).toBe(false);
    expect(ok({ $eq: 1.5 })).toBe(false);
    expect(ok({ ['$'.repeat(33)]: 1 })).toBe(false);
    expect(ok(Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`$o${i}`, 1])))).toBe(true);
    expect(ok(Object.fromEntries(Array.from({ length: 301 }, (_, i) => [`$o${i}`, 1])))).toBe(false);
  });
});
