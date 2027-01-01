import { describe, expect, it } from 'vitest';
import type { CondNode, GroupNode, RawNode } from '@shared/types';
import { printFilter } from '../../src/pages/Workspace/filterTree';
import {
  dimFor,
  emptyCond,
  EMPTY_ROOT,
  groupPosition,
  pathKey,
  pathsEqual,
  problemLabels,
  rowIdentity,
  rowsSummary,
  sameRow,
  seedTree,
  toggleDisabled,
  type FilterDraft,
} from '../../src/pages/Workspace/QueryBuilder/treeRows';

const cond = (field: string, over: Partial<CondNode> = {}): CondNode => ({ ...emptyCond(), field, value: 'x', ...over });
const raw = (json: string): RawNode => ({ kind: 'raw', json });
const group = (children: GroupNode['children'], over: Partial<GroupNode> = {}): GroupNode => ({
  kind: 'group',
  logic: '$and',
  children,
  ...over,
});

describe('rows and their places', () => {
  it('names a path for keys and for people', () => {
    expect(pathKey([])).toBe('root');
    expect(pathKey([1, 0])).toBe('1.0');
    expect(groupPosition([1, 0])).toBe('2.1');
    expect(pathsEqual([1, 0], [1, 0])).toBe(true);
    expect(pathsEqual([1], [1, 0])).toBe(false);
    expect(pathsEqual([1, 0], [1])).toBe(false);
    expect(pathsEqual([1, 0], [1, 2])).toBe(false);
  });

  it('starts from a blank condition and an empty AND', () => {
    expect(emptyCond()).toEqual({ kind: 'cond', field: '', op: '$eq', valType: 'string', value: '' });
    expect(EMPTY_ROOT).toEqual({ kind: 'group', logic: '$and', children: [] });
  });

  it('keeps a row its identity through its own edits only', () => {
    const a = cond('a');
    const b = cond('a');
    expect(rowIdentity(a)).toBe(rowIdentity(a));
    expect(rowIdentity(b)).not.toBe(rowIdentity(a));
    const edited = sameRow(a, { ...a, value: 'y' });
    expect(edited.value).toBe('y');
    expect(rowIdentity(edited)).toBe(rowIdentity(a));
  });

  it('switches a row off and back on without leaving a flag behind', () => {
    const off = toggleDisabled(cond('a'));
    expect(off.disabled).toBe(true);
    expect(toggleDisabled(off).disabled).toBeUndefined();
    expect(dimFor(off)).toBe(0.5);
    expect(dimFor(cond('a'))).toBeUndefined();
  });
});

describe('rowsSummary', () => {
  it('counts conditions, those switched on, and those still blank', () => {
    expect(rowsSummary(group([]))).toBe('');
    expect(rowsSummary(group([cond('a')]))).toBe('1 condition');
    expect(rowsSummary(group([cond('a'), raw('{"b":1}')]))).toBe('2 conditions');
    expect(rowsSummary(group([cond('a'), cond('b', { disabled: true })]))).toBe('1 of 2 conditions on');
    expect(rowsSummary(group([cond('a'), cond(' '), raw(' ')]))).toBe('3 conditions · 2 not filled in');
  });

  it('counts inside groups, and a switched-off group switches off all it holds', () => {
    const nested = group([cond('a'), cond('')]);
    expect(rowsSummary(group([cond('x'), nested]))).toBe('3 conditions · 1 not filled in');
    expect(rowsSummary(group([cond('x'), { ...nested, disabled: true }]))).toBe('1 of 3 conditions on');
    expect(rowsSummary(group([cond('x'), group([nested], { disabled: true })]))).toBe('1 of 3 conditions on');
  });
});

it('names each blocked row once', () => {
  const root = group([cond('age'), raw('{oops'), group([cond('age')])]);
  const problem = (path: number[]) => ({ path, reason: 'x' }) as never;
  expect(problemLabels(root, [problem([0]), problem([1]), problem([2, 0])])).toEqual(['age', 'raw clause']);
  expect(problemLabels(root, [problem([9])])).toEqual(['raw clause']);
});

describe('seedTree (W13 §5.7)', () => {
  const textOf = (root: GroupNode): string => {
    const printed = printFilter(root);
    return printed.ok ? printed.json : '';
  };
  const text = textOf(group([cond('a')]));
  const other = { root: group([cond('z')]), text: textOf(group([cond('z')])) };
  const draftOf = (root: GroupNode, queryRaw = text): FilterDraft => ({ root, queryRaw });
  // Prints to `text`, and holds what the text cannot: a switched-off row.
  const faithful = draftOf(group([cond('a'), cond('b', { disabled: true })]));

  it('reads the text when there is no draft', () => {
    const seeded = seedTree(text, undefined);
    expect(seeded).toMatchObject({ readOnly: false, problems: [], syncedText: text });
    expect(seeded.root.children).toHaveLength(1);
  });

  it('shows the draft while it still stands for the text', () => {
    expect(seedTree(text, faithful)).toEqual({ root: faithful.root, readOnly: false, problems: [], syncedText: text });
  });

  it('ignores a draft for other text, one that prints to something else, and a malformed one', () => {
    for (const draft of [
      draftOf(faithful.root, '{"a":"y"}'),
      draftOf(group([cond('z')])),
      // True to its own text, which is not this one.
      draftOf(other.root, other.text),
      { root: { kind: 'nonsense' }, queryRaw: text } as unknown as FilterDraft,
    ]) {
      const seeded = seedTree(text, draft);
      expect(seeded.root).not.toBe(draft.root);
      expect(seeded).toMatchObject({ readOnly: false, syncedText: text });
      expect((seeded.root.children[0] as CondNode).field).toBe('a');
    }
  });

  it('keeps a draft with a row that cannot print yet, and says which', () => {
    const blocked = draftOf(group([cond('a'), raw('{oops')]));
    const seeded = seedTree(text, blocked);
    expect(seeded.root).toBe(blocked.root);
    expect(seeded.problems.map((p) => p.path)).toEqual([[1]]);
  });

  it('freezes on text that does not parse, on the draft when there is one', () => {
    expect(seedTree('{oops', undefined)).toEqual({ root: EMPTY_ROOT, readOnly: true, problems: [], syncedText: null });
    expect(seedTree('{oops', faithful)).toEqual({ root: faithful.root, readOnly: true, problems: [], syncedText: text });
  });
});
