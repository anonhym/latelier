import { describe, expect, it } from 'vitest';
import { tabBareName, tabDbSuffix } from '../../src/pages/Workspace/tabClash';
import { tabLabel } from '../../src/pages/Workspace/tabActions';
import type { CollectionTab, ScriptTab, ServerTab } from '@shared/types';

const coll = (id: string, connectionId: string, dbName: string, collection: string): CollectionTab =>
  ({ id, kind: 'collection', connectionId, dbName, collection, state: {} }) as CollectionTab;
const script = (id: string, connectionId: string, title: string): ScriptTab =>
  ({ id, kind: 'script', connectionId, state: { title } }) as unknown as ScriptTab;
const server = (id: string, connectionId: string): ServerTab =>
  ({ id, kind: 'server', connectionId, dbName: '', collection: '', state: {} }) as unknown as ServerTab;

describe('tabBareName', () => {
  it('names each kind', () => {
    expect(tabBareName(coll('a', 'c1', 'shop', 'orders'))).toBe('orders');
    expect(tabBareName(coll('a', 'c1', 'shop', ''))).toBe('(empty)');
    expect(tabBareName(script('s', 'c1', 'Script 3'))).toBe('Script 3');
    expect(tabBareName(script('s', 'c1', ''))).toBe('Script');
    expect(tabBareName(server('v', 'c1'))).toBe('Server');
  });
});

describe('tabDbSuffix', () => {
  it('is null while the name is unique', () => {
    const a = coll('a', 'c1', 'shop', 'orders');
    expect(tabDbSuffix(a, [a, coll('b', 'c1', 'shop', 'users')])).toBeNull();
    expect(tabDbSuffix(a, [a])).toBeNull();
  });

  it('names the database on both tabs of a clash inside one Connection', () => {
    const a = coll('a', 'c1', 'shop', 'orders');
    const b = coll('b', 'c1', 'archive', 'orders');
    expect(tabDbSuffix(a, [a, b])).toBe('shop');
    expect(tabDbSuffix(b, [a, b])).toBe('archive');
  });

  it('does not count the same name under another Connection: the header answers there', () => {
    const a = coll('a', 'c1', 'shop', 'orders');
    const b = coll('b', 'c2', 'shop', 'orders');
    expect(tabDbSuffix(a, [a, b])).toBeNull();
    expect(tabDbSuffix(b, [a, b])).toBeNull();
    expect(tabLabel(a, [a, b])).toBe('orders');
  });

  it('counts a script titled like the collection, in the same Connection', () => {
    const a = coll('a', 'c1', 'shop', 'orders');
    const s = script('s', 'c1', 'orders');
    expect(tabDbSuffix(a, [a, s])).toBe('shop');
    expect(tabDbSuffix(s, [a, s])).toBeNull();
  });

  it('never suffixes a script or a server tab', () => {
    const s = script('s', 'c1', 'Script 1');
    const t = script('t', 'c1', 'Script 1');
    const v = server('v', 'c1');
    expect(tabDbSuffix(s, [s, t])).toBeNull();
    expect(tabDbSuffix(v, [v, server('w', 'c1')])).toBeNull();
  });
});
