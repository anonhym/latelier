// The renderer's copy of the Agent namespace rules must say what main's guard says.
import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { isDeniedCollection, isDeniedDatabase } from '../../electron/agent/namespaceGuard';
import { isLinkableNamespace } from '../../src/features/appLinks/linkNamespace';

const NAMES = ['admin', 'ADMIN', 'Local', 'config', 'configs', 'administrator', 'shop', 'system', 'system.', 'system.views', 'mysystem.x', 'System.x', ''];

describe('isLinkableNamespace', () => {
  it('agrees with the Agent namespace guard on every sample name pair', () => {
    for (const database of NAMES) {
      for (const collection of NAMES) {
        expect(isLinkableNamespace(database, collection), `${database}.${collection}`).toBe(!isDeniedDatabase(database) && !isDeniedCollection(collection));
      }
    }
  });

  it('agrees with it on any generated name pair', () => {
    const name = fc.oneof(fc.constantFrom(...NAMES), fc.string({ maxLength: 12 }), fc.string({ maxLength: 6 }).map((s) => `system.${s}`));
    fc.assert(
      fc.property(name, name, (database, collection) => {
        expect(isLinkableNamespace(database, collection)).toBe(!isDeniedDatabase(database) && !isDeniedCollection(collection));
      }),
    );
  });
});
