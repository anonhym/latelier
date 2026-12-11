// X30 §19.6: the Connection and Tool options of All activity, from the log's facets and the Connections the app holds.
import { describe, expect, it } from 'vitest';
import { connectionOptions, namesUnseenFacet, toolOptions } from '../../src/features/agents/activityFilters';

describe('connectionOptions', () => {
  it('offers each Connection the app holds, by its current name, sorted', () => {
    expect(
      connectionOptions([{ id: 'c2', name: 'Old name' }], [{ id: 'c2', name: 'Zed' }, { id: 'c1', name: 'alpha' }], undefined),
    ).toEqual([
      { value: 'c1', label: 'alpha' },
      { value: 'c2', label: 'Zed' },
    ]);
  });

  it('offers a Connection the log holds and the app no longer does, by its last name, marked deleted', () => {
    expect(connectionOptions([{ id: 'gone', name: 'Shop' }], [{ id: 'c1', name: 'Crm' }], undefined)).toEqual([
      { value: 'c1', label: 'Crm' },
      { value: 'gone', label: 'Shop (deleted)' },
    ]);
  });

  it('reads a deleted Connection whose rows held no name as "(deleted Connection <short id>)", so two such are told apart', () => {
    expect(connectionOptions([{ id: 'gone-1234-5678', name: null }], [], undefined)).toEqual([{ value: 'gone-1234-5678', label: '(deleted Connection gone-123)' }]);
    expect(connectionOptions([{ id: 'gone-1234-5678', name: '' }], [], undefined)).toEqual([{ value: 'gone-1234-5678', label: '(deleted Connection gone-123)' }]);
    expect(connectionOptions([{ id: 'aaaaaaaa-1', name: null }, { id: 'bbbbbbbb-2', name: null }], [], undefined).map((o) => o.label)).toEqual([
      '(deleted Connection aaaaaaaa)',
      '(deleted Connection bbbbbbbb)',
    ]);
  });

  it('always offers the selected Connection, so the select does not show another one', () => {
    expect(connectionOptions([], [], 'c9')).toEqual([{ value: 'c9', label: '(deleted Connection c9)' }]);
    // A selected one the app holds keeps its name, once.
    expect(connectionOptions([], [{ id: 'c1', name: 'Shop' }], 'c1')).toEqual([{ value: 'c1', label: 'Shop' }]);
    expect(connectionOptions([{ id: 'c1', name: 'Shop' }], [], 'c1')).toEqual([{ value: 'c1', label: 'Shop (deleted)' }]);
  });

  it('has nothing to offer when nothing is known', () => {
    expect(connectionOptions([], [], undefined)).toEqual([]);
  });

  it('breaks a tie between two Connections of one name on id', () => {
    expect(connectionOptions([], [{ id: 'b', name: 'Shop' }, { id: 'a', name: 'Shop' }], undefined).map((o) => o.value)).toEqual(['a', 'b']);
  });
});

describe('toolOptions', () => {
  it('lists each tool once, sorted, labelled as it is', () => {
    expect(toolOptions(['find', 'count', 'find'], undefined)).toEqual([
      { value: 'count', label: 'count' },
      { value: 'find', label: 'find' },
    ]);
  });

  it('always offers the selected tool, once', () => {
    expect(toolOptions([], 'distinct')).toEqual([{ value: 'distinct', label: 'distinct' }]);
    expect(toolOptions(['find'], 'find')).toEqual([{ value: 'find', label: 'find' }]);
  });

  it('has nothing to offer for no tool', () => {
    expect(toolOptions([], undefined)).toEqual([]);
  });
});

describe('namesUnseenFacet', () => {
  const facets = { connections: [{ id: 'c1', name: 'Shop' }], tools: ['find'] };

  it('is false for a call whose tool and Connection are listed', () => {
    expect(namesUnseenFacet({ tool: 'find', connectionId: 'c1' }, facets)).toBe(false);
  });

  it('is true for a tool that is not listed, or a Connection that is not', () => {
    expect(namesUnseenFacet({ tool: 'count', connectionId: 'c1' }, facets)).toBe(true);
    expect(namesUnseenFacet({ tool: 'find', connectionId: 'c2' }, facets)).toBe(true);
  });

  it('does not count a call with no Connection as an unseen one', () => {
    expect(namesUnseenFacet({ tool: 'find', connectionId: null }, facets)).toBe(false);
    expect(namesUnseenFacet({ tool: 'count', connectionId: null }, facets)).toBe(true);
  });

  it('is true for everything while nothing is listed yet', () => {
    expect(namesUnseenFacet({ tool: 'find', connectionId: 'c1' }, { connections: [], tools: [] })).toBe(true);
  });
});
