import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { formatBody } from '../../src/pages/Workspace/Aggregation/pipeline';

describe('formatBody', () => {
  it('lays any JSON out as JSON.stringify does, from any spacing, and is a fixpoint', () => {
    fc.assert(
      fc.property(fc.jsonValue(), fc.constantFrom(0, 4, '\t'), (value, indent) => {
        const want = JSON.stringify(value, null, 2);
        const out = formatBody(JSON.stringify(value, null, indent));
        // -0 and friends are written the same by both stringify calls.
        expect(out).toBe(want);
        expect(formatBody(out)).toBe(out);
      }),
    );
  });
});
