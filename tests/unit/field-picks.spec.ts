// The selection rules of a document's field tree (#158): what each gesture
// selects, and what a drag or the field menu then takes.
import { describe, it, expect } from 'vitest';
import { flattenVisibleFieldRows } from '../../src/pages/Workspace/views/docFieldFlatten';
import {
  clearPicks,
  coversPick,
  extendPicks,
  isPickable,
  NO_PICKS,
  pickedFields,
  togglePick,
  visiblePicks,
} from '../../src/pages/Workspace/views/fieldPicks';

const DOC = { a: 1, b: { x: 2, y: 3 }, c: 4, d: 5, e: 6 };
const rows = flattenVisibleFieldRows(DOC, 'd', new Set(['d::b']));
const key = (name: string) => `d::${name}`;
const names = (picked: ReadonlySet<string>) => [...picked].map((p) => p.slice(3)).sort((x, y) => x.localeCompare(y));

describe('togglePick', () => {
  it('adds a row, then takes it off again, leaving the others and the state it was given', () => {
    const one = togglePick(NO_PICKS, key('a'));
    const two = togglePick(one, key('c'));
    expect(names(two.picked)).toEqual(['a', 'c']);
    expect(names(togglePick(two, key('a')).picked)).toEqual(['c']);
    expect(names(one.picked)).toEqual(['a']);
    expect(NO_PICKS.picked.size).toBe(0);
  });
});

describe('extendPicks', () => {
  it('selects from the anchor to the row, in either direction, children of an expanded field included', () => {
    const from = clearPicks(key('c'));
    expect(names(extendPicks(from, rows, key('c'), key('a')).picked)).toEqual(['a', 'b', 'b.x', 'b.y', 'c']);
    expect(names(extendPicks(from, rows, key('c'), key('e')).picked)).toEqual(['c', 'd', 'e']);
  });

  it('redraws the range from the same anchor, so going back shrinks it', () => {
    const wide = extendPicks(clearPicks(key('a')), rows, key('a'), key('e'));
    expect(names(extendPicks(wide, rows, key('e'), key('b')).picked)).toEqual(['a', 'b']);
  });

  it('adds to what was selected one by one', () => {
    const picks = togglePick(togglePick(NO_PICKS, key('a')), key('d'));
    const wide = extendPicks(picks, rows, key('d'), key('e'));
    expect(names(wide.picked)).toEqual(['a', 'd', 'e']);
    expect(names(extendPicks(wide, rows, key('e'), key('d')).picked)).toEqual(['a', 'd']);
  });

  it('starts a new range at the active row once the user moved off the last one, keeping the first', () => {
    const first = extendPicks(clearPicks(key('a')), rows, key('a'), key('b'));
    const second = extendPicks(first, rows, key('d'), key('e'));
    expect(names(second.picked)).toEqual(['a', 'b', 'd', 'e']);
    expect(names(extendPicks(second, rows, key('e'), key('d')).picked)).toEqual(['a', 'b', 'd']);
  });

  it('starts at the active row when nothing was clicked yet', () => {
    expect(names(extendPicks(NO_PICKS, rows, key('c'), key('d')).picked)).toEqual(['c', 'd']);
  });

  it('starts at the active row when the anchor is no longer listed', () => {
    const inside = extendPicks(clearPicks(key('b.x')), rows, key('b.x'), key('c'));
    const collapsed = flattenVisibleFieldRows(DOC, 'd', new Set());
    expect(names(extendPicks(inside, collapsed, key('c'), key('d')).picked)).toEqual(['b.x', 'b.y', 'c', 'd']);
  });

  it('changes nothing when an end of the range is not listed', () => {
    const picks = togglePick(NO_PICKS, key('a'));
    expect(extendPicks(picks, rows, key('a'), key('gone'))).toBe(picks);
  });

  it('passes over a field that holds undefined', () => {
    const withGap = flattenVisibleFieldRows({ a: 1, b: undefined, c: 3 }, 'd', new Set());
    expect(names(extendPicks(clearPicks(key('a')), withGap, key('a'), key('c')).picked)).toEqual(['a', 'c']);
    expect(withGap.map(isPickable)).toEqual([true, false, true]);
  });
});

describe('visiblePicks', () => {
  it('lists the selected rows in document order, whatever order they were selected in', () => {
    expect([...visiblePicks(rows, new Set([key('d'), key('a')])).keys()]).toEqual([key('a'), key('d')]);
  });

  it('leaves out a row inside a collapsed field, and one whose value became undefined', () => {
    const now = flattenVisibleFieldRows({ ...DOC, c: undefined }, 'd', new Set());
    expect([...visiblePicks(now, new Set([key('b.x'), key('a'), key('c')])).keys()]).toEqual([key('a')]);
  });
});

describe('coversPick', () => {
  const picks = visiblePicks(rows, new Set([key('b.x')]));
  it('is true for the row itself and the fields above it only', () => {
    expect(coversPick(key('b.x'), picks)).toBe(true);
    expect(coversPick(key('b'), picks)).toBe(true);
    expect(coversPick(key('b.y'), picks)).toBe(false);
    expect(coversPick(key('a'), new Map())).toBe(false);
  });
});

describe('pickedFields', () => {
  it('gives every selected field for one of several, and nothing for a lone or unselected row', () => {
    const picks = visiblePicks(rows, new Set([key('b.x'), key('a')]));
    expect(pickedFields(key('a'), picks)).toEqual([
      { field: 'a', value: 1 },
      { field: 'b.x', value: 2 },
    ]);
    expect(pickedFields(key('c'), picks)).toBeUndefined();
    expect(pickedFields(key('a'), visiblePicks(rows, new Set([key('a')])))).toBeUndefined();
  });

  it('names a field holding a dot by its segments', () => {
    const dotted = flattenVisibleFieldRows({ 'a.b': 1, c: 2 }, 'd', new Set());
    const all = visiblePicks(dotted, new Set(dotted.map((r) => r.path)));
    expect(pickedFields(key('c'), all)?.[0]).toEqual({ field: 'a.b', value: 1, segments: ['a.b'] });
  });
});
