import { describe, expect, it } from 'vitest';
import { overflowGroups, tabCountLabel } from '../../src/pages/Workspace/tabOverflowList';
import type { WorkspaceTab } from '@shared/types';

const tab = (id: string, connectionId: string, pinned = false) =>
  ({ id, connectionId, pinned, kind: 'collection', dbName: 'db', collection: id, state: {} }) as unknown as WorkspaceTab;

describe('overflowGroups', () => {
  const prod = { name: 'Prod', color: '#7c6af7' };

  it('lists every tab grouped by Connection, in the order the strip draws them', () => {
    const out = overflowGroups(
      [
        { connectionId: 'c2', connection: { name: 'Staging', color: '#1A5068' }, tabs: [tab('x', 'c2'), tab('y', 'c2')] },
        { connectionId: 'c1', connection: prod, tabs: [tab('b', 'c1', true), tab('a', 'c1')] },
      ],
      (t) => `label:${t.id}`,
    );
    expect(out.map((g) => [g.connectionId, g.name, g.color])).toEqual([
      ['c2', 'Staging', '#1A5068'],
      ['c1', 'Prod', '#7c6af7'],
    ]);
    expect(out[1]!.tabs).toEqual([
      { id: 'b', label: 'label:b', pinned: true },
      { id: 'a', label: 'label:a', pinned: false },
    ]);
  });

  it('names a Connection that has not loaded as unresolved, with no colour', () => {
    const [g] = overflowGroups([{ connectionId: 'c9', connection: null, tabs: [tab('a', 'c9')] }], (t) => t.id);
    expect(g).toMatchObject({ name: '(unresolved connection)', color: null });
  });

  it('leaves out a group with no tab', () => {
    expect(overflowGroups([{ connectionId: 'c1', connection: prod, tabs: [] }], (t) => t.id)).toEqual([]);
  });
});

describe('tabCountLabel', () => {
  it('reads tab or tabs', () => {
    expect(tabCountLabel(0)).toBe('0 tabs');
    expect(tabCountLabel(1)).toBe('1 tab');
    expect(tabCountLabel(9)).toBe('9 tabs');
  });
});
