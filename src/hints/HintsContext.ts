import React from 'react';
import type { FeatureHintId } from '@shared/types';

export interface HintsContextValue {
  loaded: boolean;
  settled: boolean;
  isDismissed: (id: FeatureHintId) => boolean;
  dismiss: (id: FeatureHintId) => void;
  reset: () => void;
  registerCandidate: (id: FeatureHintId) => void;
  unregisterCandidate: (id: FeatureHintId) => void;
  visibleId: FeatureHintId | null;
  /**
   * A hint the user asked for (X06 §9): it shows wherever its anchor is, even
   * if its own condition is false or it was dismissed before. Nothing else
   * shows by itself until it closes.
   */
  requestedId: FeatureHintId | null;
  request: (id: FeatureHintId) => void;
  cancelRequest: (id: FeatureHintId) => void;
  /** Hints that must not appear by themselves for now; an empty list gives them back. */
  holdBack: (ids: readonly FeatureHintId[]) => void;
  recordSessionEvent: (kind: string, key: string) => void;
  getSessionEventCount: (kind: string, key: string) => number;
}

export const HintsContext = React.createContext<HintsContextValue | null>(null);

// Inert defaults used when no provider is mounted (e.g. component tests that
// render Workspace standalone). Hints stay invisible; sessions counters
// always read 0; dismiss/reset are no-ops.
const NULL_HINTS: HintsContextValue = {
  loaded: false,
  settled: false,
  isDismissed: () => true,
  dismiss: () => {},
  reset: () => {},
  registerCandidate: () => {},
  unregisterCandidate: () => {},
  visibleId: null,
  requestedId: null,
  request: () => {},
  cancelRequest: () => {},
  holdBack: () => {},
  recordSessionEvent: () => {},
  getSessionEventCount: () => 0,
};

export function useHints(): HintsContextValue {
  return React.useContext(HintsContext) ?? NULL_HINTS;
}
