import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { sampleValues } from '../../src/pages/Workspace/schemaValues';
import { SECRET_FIELD_KEYS, isSecretFieldPath } from '../../src/utils/secretFieldPath';

// Every string under a secret name carries this mark, and no other string does.
const MARK = 'LEAK:';

const secretName = fc
  .constantFrom(...SECRET_FIELD_KEYS)
  .chain((k) => fc.mixedCase(fc.constant(k)))
  .chain((k) => fc.constantFrom(k, `user.${k}`, `${k}.x`));
const plainName = fc.constantFrom('a', 'b', 'items', 'a.b', '$x', '', '__proto__', 'apiToken');
const plainLeaf = fc.oneof(fc.constant('plain'), fc.constant(null), fc.constant({ $numberInt: '1' }));

/** Documents as JSON text, so `__proto__` is an own property. */
function object(inSecret: boolean, depth: number): fc.Arbitrary<string> {
  const entry = fc.oneof(
    plainName.chain((n) => value(inSecret, depth).map((v) => `${JSON.stringify(n)}:${v}`)),
    secretName.chain((n) => value(true, depth).map((v) => `${JSON.stringify(n)}:${v}`)),
  );
  return fc.uniqueArray(entry, { maxLength: 4, selector: (e) => e.split(':')[0]! }).map((es) => `{${es.join(',')}}`);
}

function value(inSecret: boolean, depth: number): fc.Arbitrary<string> {
  const leaf = inSecret
    ? fc.string().map((s) => JSON.stringify(MARK + s))
    : plainLeaf.map((v) => JSON.stringify(v));
  if (depth === 0) return leaf;
  const list = fc.array(value(inSecret, depth - 1), { maxLength: 3 }).map((vs) => `[${vs.join(',')}]`);
  const code = object(inSecret, 0).map((scope) => `{"$code":"f","$scope":${scope}}`);
  return fc.oneof(leaf, list, object(inSecret, depth - 1), code);
}

describe('sampleValues — property', () => {
  it('has no output with a value under a secret-named path', () => {
    fc.assert(
      fc.property(fc.array(object(false, 3), { maxLength: 4 }), (texts) => {
        const out = sampleValues(texts.map((t) => JSON.parse(t) as unknown));
        for (const [path, field] of out) {
          expect(isSecretFieldPath(path)).toBe(false);
          expect(JSON.stringify([...field.values])).not.toContain(MARK);
        }
      }),
      { numRuns: 500 },
    );
  });
});
