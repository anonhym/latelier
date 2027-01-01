import React from 'react';
import type { FeatureHintId } from '@shared/types';
import { useHints } from './HintsContext';

export interface UseFeatureHintResult {
  visible: boolean;
  dismiss: () => void;
}

// Suppress all feature hints under the e2e harness. Hints are floating
// popovers that race against test clicks (palette.discover, saved.create,
// etc.) and add no value to assertions.
export const HINTS_SUPPRESSED =
  typeof window !== 'undefined' &&
  (window as unknown as { __atelierEnv__?: { isTest?: boolean } }).__atelierEnv__?.isTest === true;

export function useFeatureHint(
  id: FeatureHintId,
  when: boolean,
  /** Whether the anchor is on screen, for a hint the user asked for. */
  available = true,
): UseFeatureHintResult {
  const {
    loaded,
    settled,
    isDismissed,
    visibleId,
    requestedId,
    cancelRequest,
    registerCandidate,
    unregisterCandidate,
    dismiss: hintsDismiss,
  } = useHints();

  const eligible = !HINTS_SUPPRESSED && loaded && when && !isDismissed(id);

  React.useEffect(() => {
    if (!eligible) return;
    registerCandidate(id);
    return () => unregisterCandidate(id);
  }, [eligible, id, registerCandidate, unregisterCandidate]);

  // Asked for from First steps (X06 §9). Not silenced under the e2e harness:
  // it only ever follows a click, so it cannot race one.
  const requested = requestedId === id && available;
  // Once its anchor leaves the screen the request is over, or the hint would
  // come back by itself the next time the user passes by.
  const wasShown = React.useRef(false);
  React.useEffect(() => {
    if (requested) wasShown.current = true;
    else if (wasShown.current) {
      wasShown.current = false;
      cancelRequest(id);
    }
  }, [requested, cancelRequest, id]);

  // So is one whose screen goes away: the provider outlives it.
  React.useEffect(() => () => cancelRequest(id), [cancelRequest, id]);

  const visible = requested || (eligible && settled && visibleId === id);
  const dismiss = React.useCallback(() => hintsDismiss(id), [hintsDismiss, id]);

  return { visible, dismiss };
}
