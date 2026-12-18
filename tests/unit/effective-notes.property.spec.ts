import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import type { Note } from '@shared/types';
import { effectiveNotes, noteKey, visibleNotes } from '../../electron/services/effectiveNotes';

const dbName = fc.constantFrom('shop', 'crm', 'a,b', '__proto__');
const collection = fc.constantFrom('', 'orders', 'users');
const field = fc.constantFrom('', 'sku', 'items.sku');

/** A row for one owner. Collection and field are generated freely: only the uniqueness the table enforces is kept. */
const rows = (owner: Note['owner'], withHidden: boolean) =>
  fc
    .uniqueArray(
      fc.record({ dbName, collection, field, hidden: withHidden ? fc.boolean() : fc.constant(false) }),
      { selector: noteKey, maxLength: 8 },
    )
    .map((list) =>
      list.map(
        (r, i): Note => ({
          id: `${'connectionId' in owner ? 'c' : 'f'}${i}`,
          owner,
          ...r,
          text: r.hidden ? '' : 'text',
          reviewed: true,
          authorKind: 'user',
          authorTokenId: null,
          authorName: null,
          createdAt: 't',
          updatedAt: 't',
        }),
      ),
    );

const connectionRows = rows({ connectionId: 'c1' }, true);
const familyRows = rows({ familyId: 'f1' }, false);

describe('effectiveNotes', () => {
  it('lists every target at most once', () => {
    fc.assert(
      fc.property(connectionRows, familyRows, (c, f) => {
        const keys = effectiveNotes(c, f).map(noteKey);
        expect(new Set(keys).size).toBe(keys.length);
      }),
    );
  });

  it('lists every Family target exactly once unless a Connection row replaces it, and never loses a Connection target that hides something', () => {
    fc.assert(
      fc.property(connectionRows, familyRows, (c, f) => {
        const result = effectiveNotes(c, f);
        const keys = new Set(result.map(noteKey));
        for (const row of f) expect(keys.has(noteKey(row))).toBe(true);
        const familyKeys = new Set(f.map(noteKey));
        for (const row of c) {
          const expected = !row.hidden || familyKeys.has(noteKey(row));
          expect(keys.has(noteKey(row))).toBe(expected);
        }
      }),
    );
  });

  it('shows no shared text on a target a hidden Override covers', () => {
    fc.assert(
      fc.property(connectionRows, familyRows, (c, f) => {
        const visible = visibleNotes(effectiveNotes(c, f));
        const hiddenKeys = new Set(c.filter((r) => r.hidden).map(noteKey));
        for (const n of visible) expect(hiddenKeys.has(noteKey(n))).toBe(false);
      }),
    );
  });

  it('is sorted by Database, Collection and field', () => {
    fc.assert(
      fc.property(connectionRows, familyRows, (c, f) => {
        const result = effectiveNotes(c, f);
        for (let i = 1; i < result.length; i += 1) {
          const a = result[i - 1];
          const b = result[i];
          const order =
            a.dbName.localeCompare(b.dbName) || a.collection.localeCompare(b.collection) || a.field.localeCompare(b.field);
          expect(order).toBeLessThanOrEqual(0);
        }
      }),
    );
  });
});
