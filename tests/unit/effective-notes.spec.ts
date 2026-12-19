import { describe, it, expect } from 'vitest';
import type { EffectiveNote, Note } from '@shared/types';
import { effectiveNotes, noteKey, visibleNotes } from '../../electron/services/effectiveNotes';

const CONN = { connectionId: 'c1' };
const FAM = { familyId: 'f1' };

function note(over: Partial<Note> & { id: string }): Note {
  return {
    owner: CONN,
    dbName: 'shop',
    collection: 'orders',
    field: '',
    text: 'text',
    hidden: false,
    reviewed: true,
    authorKind: 'user',
    authorTokenId: null,
    authorName: null,
    createdAt: 't',
    updatedAt: 't',
    ...over,
  };
}

const own = (over: Partial<Note> & { id: string }) => note({ owner: CONN, ...over });
const shared = (over: Partial<Note> & { id: string }) => note({ owner: FAM, ...over });

describe('noteKey', () => {
  it('is the Database, Collection and field, so no text or owner decides it', () => {
    expect(noteKey({ dbName: 'a', collection: 'b', field: 'c' })).toBe('["a","b","c"]');
    expect(noteKey(own({ id: '1', text: 'x' }))).toBe(noteKey(shared({ id: '2', text: 'y' })));
  });

  it('keeps a name holding a separator from colliding with another target', () => {
    expect(noteKey({ dbName: 'a,b', collection: 'c', field: '' })).not.toBe(
      noteKey({ dbName: 'a', collection: 'b,c', field: '' }),
    );
  });
});

describe('effectiveNotes', () => {
  it('lists a Connection row nothing replaces as local', () => {
    expect(effectiveNotes([own({ id: 'n1' })], [])).toEqual([{ ...own({ id: 'n1' }), origin: 'local' }]);
  });

  it('lists a Family row nothing replaces as shared', () => {
    expect(effectiveNotes([], [shared({ id: 's1' })])).toEqual([{ ...shared({ id: 's1' }), origin: 'shared' }]);
  });

  it('turns a Connection row over a Family row into an override naming the shared Note', () => {
    const result = effectiveNotes([own({ id: 'o1', text: 'mine' })], [shared({ id: 's1', text: 'theirs' })]);
    expect(result).toEqual([{ ...own({ id: 'o1', text: 'mine' }), origin: 'override', sharedNoteId: 's1' }]);
  });

  it('keeps a hidden Override in the set so the shared Note stays hidden on this Connection', () => {
    const hiddenRow = own({ id: 'o1', hidden: true, text: '' });
    const result = effectiveNotes([hiddenRow], [shared({ id: 's1' })]);
    expect(result).toEqual([{ ...hiddenRow, origin: 'override', sharedNoteId: 's1' }]);
    expect(result.some((n) => n.id === 's1')).toBe(false);
  });

  it('drops a hidden Connection row with no shared counterpart: it hides nothing', () => {
    expect(effectiveNotes([own({ id: 'o1', hidden: true, text: '' })], [])).toEqual([]);
    // A different target does not count as a counterpart.
    const result = effectiveNotes(
      [own({ id: 'o1', hidden: true, text: '', collection: 'users' })],
      [shared({ id: 's1', collection: 'orders' })],
    );
    expect(result.map((n) => n.id)).toEqual(['s1']);
  });

  it('matches by Database, Collection and field, each one deciding', () => {
    const family = [
      shared({ id: 's-db', collection: '', field: '' }),
      shared({ id: 's-coll', collection: 'orders', field: '' }),
      shared({ id: 's-field', collection: 'orders', field: 'sku' }),
    ];
    const connection = [own({ id: 'o-coll', collection: 'orders', field: '' })];
    const result = effectiveNotes(connection, family);
    expect(result.map((n) => [n.id, n.origin])).toEqual([
      ['s-db', 'shared'],
      ['o-coll', 'override'],
      ['s-field', 'shared'],
    ]);
    // Same collection and field under another Database is a different target.
    const other = effectiveNotes([own({ id: 'o1', dbName: 'crm' })], [shared({ id: 's1', dbName: 'shop' })]);
    expect(other.map((n) => n.origin).sort((a, b) => a.localeCompare(b))).toEqual(['local', 'shared']);
  });

  it('still lists a shared Note on a Database the Connection lacks', () => {
    expect(effectiveNotes([], [shared({ id: 's1', dbName: 'ghost' })]).map((n) => n.id)).toEqual(['s1']);
  });

  it('sorts by Database, then Collection, then field, with localeCompare', () => {
    const rows = [
      own({ id: 'f2', dbName: 'b', collection: 'x', field: 'z' }),
      own({ id: 'c2', dbName: 'b', collection: 'y', field: '' }),
      own({ id: 'f1', dbName: 'b', collection: 'x', field: 'a' }),
      own({ id: 'd1', dbName: 'a', collection: 'z', field: 'z' }),
      own({ id: 'c1', dbName: 'b', collection: 'x', field: '' }),
    ];
    expect(effectiveNotes(rows, []).map((n) => n.id)).toEqual(['d1', 'c1', 'f1', 'f2', 'c2']);
  });

  it('sorts by locale rather than by code unit', () => {
    const rows = [own({ id: 'upper', dbName: 'B' }), own({ id: 'lower', dbName: 'a' }), own({ id: 'accent', dbName: 'é' })];
    expect(effectiveNotes(rows, []).map((n) => n.id)).toEqual(['lower', 'upper', 'accent']);
  });

  it('merges and sorts a mixed set', () => {
    const result = effectiveNotes(
      [own({ id: 'l', collection: 'zebra' }), own({ id: 'o', collection: 'orders', field: 'a' })],
      [shared({ id: 's', collection: 'apple' }), shared({ id: 'so', collection: 'orders', field: 'a' })],
    );
    expect(result.map((n) => `${n.id}:${n.origin}`)).toEqual(['s:shared', 'o:override', 'l:local']);
  });

  it('does not change its inputs', () => {
    const connection = [own({ id: 'o1' })];
    const family = [shared({ id: 's1' })];
    const before = JSON.stringify([connection, family]);
    effectiveNotes(connection, family);
    expect(JSON.stringify([connection, family])).toBe(before);
  });
});

describe('visibleNotes', () => {
  it('drops a hidden Override and keeps everything else in order', () => {
    const all = effectiveNotes(
      [own({ id: 'o1', hidden: true, text: '', collection: 'orders' }), own({ id: 'l1', collection: 'users' })],
      [shared({ id: 's1', collection: 'orders' }), shared({ id: 's2', collection: 'items' })],
    );
    expect(all.map((n) => n.id)).toEqual(['s2', 'o1', 'l1']);
    expect(visibleNotes(all).map((n: EffectiveNote) => n.id)).toEqual(['s2', 'l1']);
  });

  it('returns an empty list for an empty list', () => {
    expect(visibleNotes([])).toEqual([]);
  });
});
