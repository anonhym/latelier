import { describe, expect, it } from 'vitest';
import {
  ADMIN_METHODS,
  COLLECTION_CURSOR_METHODS,
  COLLECTION_METHODS,
  CURSOR_SHAPING_METHODS,
  CURSOR_TERMINAL_METHODS,
  DB_CURSOR_METHODS,
  DB_METHODS,
} from '../../electron/script-runner/rpcSurface';
import { createRpcClient } from '../../electron/script-runner/rpcClient';
import { GLOBALS, NOT_HERE, signatureOf, SURFACE, surfaceEntry } from '../../src/components/scriptEditor/scriptSurface';

type Callable = Record<string, (...args: unknown[]) => unknown>;

// The names the facade answers by itself, on top of the lists main enforces.
const FACADE_DB = [
  'getName', 'getSiblingDB', 'getCollection', 'collection', 'admin', 'adminCommand', 'getCollectionInfos',
  'getCollectionNames',
];
const FACADE_COLLECTION = ['getIndexes'];
const FACADE_CURSOR = ['map', 'forEach', 'size', 'itcount', 'pretty', 'projection'];

const names = (entries: readonly { name: string }[]): string[] => entries.map((e) => e.name).sort((a, b) => a.localeCompare(b));
const sorted = (...sets: Iterable<string>[]): string[] =>
  [...new Set(sets.flatMap((s) => [...s]))].sort((a, b) => a.localeCompare(b));

describe('script surface catalog: the same methods as the runner', () => {
  it.each([
    ['db', sorted(DB_METHODS, FACADE_DB)],
    ['admin', sorted(ADMIN_METHODS)],
    ['collection', sorted(COLLECTION_METHODS, FACADE_COLLECTION)],
    ['cursor', sorted(CURSOR_SHAPING_METHODS, CURSOR_TERMINAL_METHODS, FACADE_CURSOR)],
  ] as const)('%s', (type, expected) => {
    expect(names(SURFACE[type])).toEqual(expected);
  });

  it('every entry is a function on the object a script really gets', () => {
    const db = createRpcClient(() => {}, () => {}).makeDb({ currentDb: 'shop' }) as Callable & { items: Callable };
    const objects = { db, admin: db.admin!() as Callable, collection: db.items, cursor: db.items.find!() as Callable };
    for (const [type, object] of Object.entries(objects)) {
      for (const { name } of SURFACE[type as keyof typeof objects]) {
        expect(typeof object[name], `${type}.${name}`).toBe('function');
      }
    }
  });

  it('says which calls give a cursor', () => {
    const cursors = (type: 'db' | 'collection') => names(SURFACE[type].filter((e) => e.returns === 'cursor'));
    expect(cursors('db')).toEqual(sorted(DB_CURSOR_METHODS));
    expect(cursors('collection')).toEqual(sorted(COLLECTION_CURSOR_METHODS));
    const chaining = names(SURFACE.cursor.filter((e) => e.returns === 'cursor'));
    expect(chaining).toEqual(sorted(CURSOR_SHAPING_METHODS, ['map', 'pretty', 'projection']));
  });

  it('a method said not to be here is not in the catalog', () => {
    for (const name of NOT_HERE.keys()) expect(surfaceEntry('collection', name), name).toBeUndefined();
  });

  it('every entry has a summary, and options only where there is an options argument', () => {
    for (const entry of Object.values(SURFACE).flat()) {
      expect(entry.summary, entry.name).not.toBe('');
      if (entry.options !== undefined) expect(entry.params, entry.name).toContain('options?');
    }
    expect(GLOBALS.every((g) => g.summary !== '')).toBe(true);
  });

  it('writes a signature', () => {
    expect(signatureOf(surfaceEntry('collection', 'updateOne')!)).toBe('updateOne(filter, update, options?)');
    expect(surfaceEntry('value', 'find')).toBeUndefined();
  });
});
