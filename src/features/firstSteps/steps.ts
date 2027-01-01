import type { FeatureHintId, FirstStepId, FirstStepsState } from '@shared/types';

// The First steps list (X06 §9): what it holds and how it changes. No React
// and no storage here; `FirstStepsProvider` owns both.

export const FIRST_STEPS_PREF_KEY = 'ui.firstSteps';

export interface FirstStep {
  id: FirstStepId;
  label: string;
  /** The hint this step covers: held back while the list shows, dismissed once the step is done. */
  hint?: FeatureHintId;
  /** ⌘-style shortcut, formatted for the platform where it is drawn. */
  shortcut?: string;
  /** The step can only be done inside an open collection. */
  needsCollection: boolean;
}

export const FIRST_STEPS: readonly FirstStep[] = [
  { id: 'open-collection', label: 'Open a collection', needsCollection: false },
  { id: 'run-query', label: 'Run a query', hint: 'run.execute', shortcut: '⌘↵', needsCollection: true },
  { id: 'preview-stage', label: 'Preview a pipeline stage', hint: 'aggregation.preview', needsCollection: true },
  { id: 'follow-reference', label: 'Follow a reference', hint: 'refs.configure', needsCollection: true },
  { id: 'find-action', label: 'Find any action', hint: 'palette.discover', shortcut: '⌘K', needsCollection: false },
];

export const COVERED_HINTS: readonly FeatureHintId[] = FIRST_STEPS.flatMap((s) => (s.hint ? [s.hint] : []));

/** The list on a profile that never stored it: only one with no saved Connection is a new user. */
export function initialFirstSteps(savedConnections: number): FirstStepsState {
  return { done: [], collapsed: false, hidden: savedConnections > 0 };
}

/** Said by both ways back, since the sidebar may be collapsed or showing Agents. */
export const FIRST_STEPS_BACK = 'First steps is back, at the bottom of the sidebar.';

/** Every step unticked and the list open: what "Show first steps" stores. */
export const RESTARTED: FirstStepsState = { done: [], collapsed: false, hidden: false };

export function allDone(state: FirstStepsState): boolean {
  return FIRST_STEPS.every((s) => state.done.includes(s.id));
}

/**
 * Ticks a step. Returns the same object when nothing changes, so a caller can
 * skip the write. A hidden list ticks nothing. The last tick also hides the
 * list: the closing words are shown from memory, so a relaunch never repeats them.
 */
export function completeStep(state: FirstStepsState, id: FirstStepId): FirstStepsState {
  if (state.hidden || state.done.includes(id)) return state;
  const next = { ...state, done: [...state.done, id] };
  return allDone(next) ? { ...next, hidden: true } : next;
}
