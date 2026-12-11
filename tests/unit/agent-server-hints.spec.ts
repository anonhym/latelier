import { describe, it, expect } from 'vitest';
import { hintFor, safeCodeName } from '../../electron/agent/serverHints';

const SYNTAX = "The server rejected the query's syntax: check operator names and value types.";
const PROJECTION = 'A projection cannot mix inclusion and exclusion (except _id), and two of its paths may not overlap.';

describe('hintFor', () => {
  it.each([
    [2, SYNTAX],
    [9, SYNTAX],
    [13, "The Connection's database user lacks permission on this namespace."],
    [26, 'The namespace does not exist; list_collections shows those that do.'],
    [166, 'This is a view, and this operation does not apply to views.'],
    [168, 'An operator is unknown to this server version.'],
    [
      292,
      'Agent reads cannot spill to disk (allowDiskUse is off). Sort on an indexed field, or $match and $limit before $sort or $group.',
    ],
    [31249, PROJECTION],
    [31254, PROJECTION],
    [40324, 'This stage is unknown to this server version: $setWindowFields needs 5.0, $densify and $fill 5.1.'],
  ])('has the table entry for server code %i', (code, hint) => {
    expect(hintFor(code)).toBe(hint);
  });

  it.each([0, 1, 3, 11000, 50, 31250, -1, 2.5, Number.NaN])('has no hint for code %s', (code) => {
    expect(hintFor(code)).toBeNull();
  });
});

describe('safeCodeName', () => {
  it.each(['BadValue', 'QueryExceededMemoryLimitNoDiskUseAllowed', 'A', 'a1B2', 'A'.repeat(64)])('keeps %s', (name) => {
    expect(safeCodeName(name)).toBe(name);
  });

  it.each([
    ['empty', ''],
    ['65 characters', 'A'.repeat(65)],
    ['a space', 'a b'],
    ['an underscore', 'a_b'],
    ['a line break at the end', 'Abc\n'],
    ['a line break at the start', '\nAbc'],
    ['a non-ASCII letter', 'Café'],
    ['a number', 7],
    ['null', null],
    ['undefined', undefined],
    ['an object', { toString: () => 'Abc' }],
  ])('drops %s', (_why, value) => {
    expect(safeCodeName(value)).toBeUndefined();
  });
});
