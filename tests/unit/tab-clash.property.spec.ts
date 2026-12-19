import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { tabConnSuffix } from '../../src/pages/Workspace/tabClash';
import { tabLabel } from '../../src/pages/Workspace/tabActions';
import type { CollectionTab, ServerTab, WorkspaceTab } from '@shared/types';

const specArb = fc.record({
  server: fc.boolean(),
  connectionId: fc.constantFrom('c1', 'c2', 'c3'),
  dbName: fc.constantFrom('shop', 'archive'),
  collection: fc.constantFrom('accounts', 'orders'),
});

// Ids are unique by position, as a real tab strip's are.
const tabsArb = fc.array(specArb, { minLength: 1, maxLength: 8 }).map((specs) =>
  specs.map((r, i): WorkspaceTab =>
    r.server
      ? ({ id: `t${i}`, kind: 'server', connectionId: r.connectionId, dbName: '', collection: '', state: {} } as unknown as ServerTab)
      : ({ id: `t${i}`, kind: 'collection', connectionId: r.connectionId, dbName: r.dbName, collection: r.collection, state: {} } as CollectionTab),
  ),
);

describe('tabConnSuffix properties', () => {
  it('names the Connection only if another Connection has a tab with an equal label', () => {
    fc.assert(
      fc.property(tabsArb, fc.integer({ min: 0, max: 7 }), (tabs, pick) => {
        const tab = tabs[pick % tabs.length]!;
        const suffix = tabConnSuffix(tab, tabs, 'atlas');
        const clash = tabs.some((t) => t.connectionId !== tab.connectionId && tabLabel(t, tabs) === tabLabel(tab, tabs));
        expect(suffix).toBe(clash ? 'atlas' : null);
      }),
    );
  });

  it('never names an unresolved Connection', () => {
    fc.assert(
      fc.property(tabsArb, (tabs) => {
        expect(tabs.every((t) => tabConnSuffix(t, tabs, null) === null)).toBe(true);
      }),
    );
  });
});
