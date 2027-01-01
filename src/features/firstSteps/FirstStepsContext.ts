import React from 'react';
import type { FirstStepId, FirstStepsState } from '@shared/types';

export interface FirstStepsValue {
  /** What to draw: null while it is unknown, hidden, or not this profile's. */
  list: FirstStepsState | null;
  /** The fifth step was just done: the closing words show until × or a relaunch. */
  finished: boolean;
  /** Tick a step. Safe to call any number of times, from anywhere. */
  complete: (id: FirstStepId) => void;
  toggleCollapsed: () => void;
  hide: () => void;
  /** Bring the list back with every step unticked. */
  restart: () => void;
}

// Inert when no provider is mounted, as the hints are: a component test that
// renders the workspace alone draws no list.
const NONE: FirstStepsValue = {
  list: null,
  finished: false,
  complete: () => {},
  toggleCollapsed: () => {},
  hide: () => {},
  restart: () => {},
};

export const FirstStepsContext = React.createContext<FirstStepsValue>(NONE);

export function useFirstSteps(): FirstStepsValue {
  return React.useContext(FirstStepsContext);
}
