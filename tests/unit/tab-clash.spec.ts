import { describe, expect, it } from 'vitest';
import { tabBareName, tabConnSuffix, tabDbSuffix } from '../../src/pages/Workspace/tabClash';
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

describe('tabConnSuffix', () => {
  it('is null while the label is unique', () => {
    const a = coll('a', 'c1', 'shop', 'orders');
    expect(tabConnSuffix(a, [a, coll('b', 'c2', 'shop', 'users')], 'atlas')).toBeNull();
    expect(tabConnSuffix(a, [a], 'atlas')).toBeNull();
  });

  it('is null for a same-Connection clash: the database suffix already answers it', () => {
    const a = coll('a', 'c1', 'shop', 'orders');
    const b = coll('b', 'c1', 'archive', 'orders');
    expect(tabConnSuffix(a, [a, b], 'atlas')).toBeNull();
    expect(tabConnSuffix(b, [a, b], 'atlas')).toBeNull();
  });

  it('names the Connection on both tabs when one name is open under two Connections', () => {
    const a = coll('a', 'c1', 'shop', 'accounts');
    const b = coll('b', 'c2', 'shop', 'accounts');
    expect(tabConnSuffix(a, [a, b], 'atlas')).toBe('atlas');
    expect(tabConnSuffix(b, [a, b], 'local dev')).toBe('local dev');
  });

  it('names the Connection on Server tabs of two Connections', () => {
    const a = server('v1', 'c1');
    const b = server('v2', 'c2');
    expect(tabConnSuffix(a, [a, b], 'atlas')).toBe('atlas');
    expect(tabConnSuffix(b, [a, b], 'local dev')).toBe('local dev');
    expect(tabConnSuffix(a, [a, server('v3', 'c1')], 'atlas')).toBeNull();
  });

  it('names a Connection only for the clash left after the database is added', () => {
    const a = coll('a', 'c1', 'shop', 'accounts');
    const a2 = coll('a2', 'c1', 'archive', 'accounts');
    const b = coll('b', 'c2', 'shop', 'accounts');
    const all = [a, a2, b];
    // a and a2 read "shop.accounts" / "archive.accounts"; b reads "accounts": no label is shared.
    expect(tabConnSuffix(a, all, 'atlas')).toBeNull();
    expect(tabConnSuffix(b, all, 'local dev')).toBeNull();
    // Another Connection's own pair of the same database and name does clash with a.
    const c = coll('c', 'c2', 'shop', 'accounts');
    const d = coll('d', 'c2', 'archive', 'accounts');
    const both = [a, a2, c, d];
    expect(tabConnSuffix(a, both, 'atlas')).toBe('atlas');
    expect(tabConnSuffix(d, both, 'local dev')).toBe('local dev');
  });

  it('never names a Connection that is not resolved yet', () => {
    const a = server('v1', 'c1');
    const b = server('v2', 'c2');
    expect(tabConnSuffix(a, [a, b], null)).toBeNull();
    expect(tabConnSuffix(a, [a, b], undefined)).toBeNull();
    expect(tabConnSuffix(a, [a, b], '')).toBeNull();
  });
});
