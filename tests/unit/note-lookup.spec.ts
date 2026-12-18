import { describe, expect, it } from 'vitest';
import type { EffectiveNote } from '@shared/types';
import {
  collectionNotes,
  fieldNotes,
  noteFor,
  noteOriginBadge,
  normalizeSamplePath,
  notesNotSeen,
  samplePathMatches,
} from '../../src/features/notes/noteLookup';

function note(over: Partial<EffectiveNote> & { id: string }): EffectiveNote {
  return {
    owner: { connectionId: 'c1' },
    dbName: 'shop',
    collection: '',
    field: '',
    text: 'text',
    hidden: false,
    reviewed: true,
    authorKind: 'user',
    authorTokenId: null,
    authorName: null,
    createdAt: '2026-12-17T00:00:00.000Z',
    updatedAt: '2026-12-17T00:00:00.000Z',
    origin: 'local',
    ...over,
  };
}

const DB = note({ id: 'db' });
const COLL = note({ id: 'coll', collection: 'orders' });
const AMOUNT = note({ id: 'amount', collection: 'orders', field: 'amount' });
const SKU = note({ id: 'sku', collection: 'orders', field: 'items.sku' });
const HIDDEN = note({ id: 'hid', collection: 'orders', field: 'status', hidden: true, text: '', origin: 'override' });
const OTHER = note({ id: 'other', collection: 'users', field: 'amount' });
const ALL = [DB, COLL, AMOUNT, SKU, HIDDEN, OTHER];

describe('noteFor', () => {
  it('finds the Note of each level by its exact target', () => {
    expect(noteFor(ALL, 'shop')?.id).toBe('db');
    expect(noteFor(ALL, 'shop', 'orders')?.id).toBe('coll');
    expect(noteFor(ALL, 'shop', 'orders', 'amount')?.id).toBe('amount');
    expect(noteFor(ALL, 'shop', 'users', 'amount')?.id).toBe('other');
  });

  it('does not let a deeper Note stand in for a shallower target', () => {
    expect(noteFor([AMOUNT], 'shop', 'orders')).toBeUndefined();
    expect(noteFor([COLL], 'shop')).toBeUndefined();
    expect(noteFor([COLL], 'shop', 'orders', 'amount')).toBeUndefined();
    expect(noteFor([AMOUNT], 'other-db', 'orders', 'amount')).toBeUndefined();
  });

  it('drops a hidden Override unless asked to keep it', () => {
    expect(noteFor(ALL, 'shop', 'orders', 'status')).toBeUndefined();
    expect(noteFor(ALL, 'shop', 'orders', 'status', true)?.id).toBe('hid');
  });
});

describe('collectionNotes and fieldNotes', () => {
  it('collectionNotes keeps only the Collection level', () => {
    expect(collectionNotes(ALL, 'shop', 'orders').map((n) => n.id)).toEqual(['coll']);
    expect(collectionNotes(ALL, 'shop', 'nothing')).toEqual([]);
  });

  it('collectionNotes keeps a hidden Override only when asked', () => {
    const hiddenColl = note({ id: 'hc', collection: 'orders', hidden: true, origin: 'override', text: '' });
    expect(collectionNotes([hiddenColl], 'shop', 'orders')).toEqual([]);
    expect(collectionNotes([hiddenColl], 'shop', 'orders', true).map((n) => n.id)).toEqual(['hc']);
  });

  it('fieldNotes lists the Collection’s field Notes by path, hiding Overrides by default', () => {
    expect(fieldNotes(ALL, 'shop', 'orders').map((n) => n.field)).toEqual(['amount', 'items.sku']);
    expect(fieldNotes(ALL, 'shop', 'orders', true).map((n) => n.field)).toEqual(['amount', 'items.sku', 'status']);
  });

  it('fieldNotes leaves the input order alone', () => {
    const input = [SKU, AMOUNT];
    fieldNotes(input, 'shop', 'orders');
    expect(input.map((n) => n.id)).toEqual(['sku', 'amount']);
  });

  it('fieldNotes is scoped to its database and Collection', () => {
    expect(fieldNotes([AMOUNT], 'other-db', 'orders')).toEqual([]);
    expect(fieldNotes([AMOUNT], 'shop', 'users')).toEqual([]);
  });
});

describe('sample paths', () => {
  it('removes array markers from a sampled path', () => {
    expect(normalizeSamplePath('items[].sku')).toBe('items.sku');
    expect(normalizeSamplePath('items.[].sku')).toBe('items.sku');
    expect(normalizeSamplePath('a.b[].c[].d')).toBe('a.b.c.d');
    expect(normalizeSamplePath('plain.path')).toBe('plain.path');
  });

  it('matches a Note path against a normalized sampled path', () => {
    expect(samplePathMatches('items.sku', 'items[].sku')).toBe(true);
    expect(samplePathMatches('items.sku', 'items.sku')).toBe(true);
    expect(samplePathMatches('items.sku', 'items.qty')).toBe(false);
    expect(samplePathMatches('items', 'items.sku')).toBe(false);
  });

  it('lists the field Notes no sampled path names', () => {
    const missing = notesNotSeen([AMOUNT, SKU, HIDDEN], ['amount', 'items[].sku']);
    expect(missing.map((n) => n.id)).toEqual(['hid']);
    expect(notesNotSeen([AMOUNT, SKU], []).map((n) => n.id)).toEqual(['amount', 'sku']);
    expect(notesNotSeen([], ['amount'])).toEqual([]);
  });
});

describe('noteOriginBadge', () => {
  it('names each origin with X23’s label and a hint about a note', () => {
    expect(noteOriginBadge(note({ id: 'a', origin: 'shared' })).label).toBe('Shared');
    expect(noteOriginBadge(note({ id: 'b', origin: 'override' })).label).toBe('Overridden here');
    expect(noteOriginBadge(note({ id: 'c', origin: 'local' })).label).toBe('Local');
    for (const origin of ['shared', 'override', 'local'] as const) {
      const { hint } = noteOriginBadge(note({ id: origin, origin }));
      expect(hint.length).toBeGreaterThan(0);
      expect(hint).not.toMatch(/rule/i);
    }
  });
});
