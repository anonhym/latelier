import { describe, it, expect } from 'vitest';
import type { FirstStepsState } from '../../shared/types';
import {
  allDone,
  completeStep,
  COVERED_HINTS,
  FIRST_STEPS,
  FIRST_STEPS_PREF_KEY,
  initialFirstSteps,
  RESTARTED,
} from '../../src/features/firstSteps/steps';
import { prefSetSchema } from '../../electron/ipc/prefKeys';

const open: FirstStepsState = { done: [], collapsed: false, hidden: false };

describe('First steps state (#38)', () => {
  it('shows the list to a profile with no saved Connection, and hides it from any other', () => {
    expect(initialFirstSteps(0)).toEqual({ done: [], collapsed: false, hidden: false });
    expect(initialFirstSteps(1)).toEqual({ done: [], collapsed: false, hidden: true });
  });

  it('ticks a step once and keeps the order it happened in', () => {
    const one = completeStep(open, 'find-action');
    expect(one).toEqual({ ...open, done: ['find-action'] });
    expect(completeStep(one, 'find-action')).toBe(one);
    expect(completeStep(one, 'run-query').done).toEqual(['find-action', 'run-query']);
    expect(open.done).toEqual([]);
  });

  it('ticks while collapsed, without opening the list', () => {
    expect(completeStep({ ...open, collapsed: true }, 'run-query')).toEqual({
      done: ['run-query'],
      collapsed: true,
      hidden: false,
    });
  });

  it('ticks nothing while hidden', () => {
    const hidden = { ...open, hidden: true };
    expect(completeStep(hidden, 'run-query')).toBe(hidden);
  });

  it('hides the list on the last step and not before', () => {
    const states = FIRST_STEPS.reduce<FirstStepsState[]>((acc, s) => [...acc, completeStep(acc.at(-1) ?? open, s.id)], []);
    expect(states.map((s) => s.hidden)).toEqual([false, false, false, false, true]);
    expect(states.map(allDone)).toEqual([false, false, false, false, true]);
  });

  it('starts again with every step unticked and the list open', () => {
    expect(RESTARTED).toEqual({ done: [], collapsed: false, hidden: false });
  });

  it('covers the four hints that teach a step', () => {
    expect(COVERED_HINTS).toEqual(['run.execute', 'aggregation.preview', 'refs.configure', 'palette.discover']);
  });

  it('shows the shortcut of the two steps that have one', () => {
    expect(FIRST_STEPS.flatMap((s) => (s.shortcut ? [[s.id, s.shortcut]] : []))).toEqual([
      ['run-query', '⌘↵'],
      ['find-action', '⌘K'],
    ]);
  });

  it('lists the five steps in order, and which need an open collection', () => {
    expect(FIRST_STEPS.map((s) => [s.label, s.needsCollection])).toEqual([
      ['Open a collection', false],
      ['Run a query', true],
      ['Preview a pipeline stage', true],
      ['Follow a reference', true],
      ['Find any action', false],
    ]);
  });
});

describe('ui.firstSteps preference', () => {
  const schema = prefSetSchema(FIRST_STEPS_PREF_KEY);

  it('takes every step this list has', () => {
    const all = { done: FIRST_STEPS.map((s) => s.id), collapsed: true, hidden: true };
    expect(schema?.safeParse(all).success).toBe(true);
  });

  it('refuses more entries than there are steps', () => {
    const six = Array.from({ length: FIRST_STEPS.length + 1 }, () => 'run-query');
    expect(schema?.safeParse({ ...open, done: six }).success).toBe(false);
  });

  it('refuses anything that is not a step id', () => {
    expect(schema?.safeParse({ ...open, done: ['orders'] }).success).toBe(false);
  });
});
