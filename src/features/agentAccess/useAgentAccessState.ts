import React from 'react';
import { api } from '../../api/atelier';
import { logFailure } from '../../utils/rendererLog';
import type { AgentAccessState } from '@shared/types';

export interface AgentAccessRead {
  /** Null until the first read lands, or while it has failed. */
  state: AgentAccessState | null;
  /** The first read failed and nothing has arrived since: say so, never "Loading…" forever. */
  failed: boolean;
  /** Reads again after a failure. */
  retry: () => void;
}

/**
 * Agent Access state, read once and kept current by main's push, with the
 * read's failure kept visible (the failure is also logged). A hook with local
 * state, not a context: each caller is cheap and event-driven.
 */
export function useAgentAccessRead(): AgentAccessRead {
  const [state, setState] = React.useState<AgentAccessState | null>(null);
  const [failed, setFailed] = React.useState(false);
  // Bumped by Retry; a read answers only for the attempt that asked.
  const [attempt, setAttempt] = React.useState(0);
  React.useEffect(() => {
    let active = true;
    let off: (() => void) | undefined;
    try {
      off = api.agentAccess.onState((s) => {
        if (!active) return;
        setState(s);
        setFailed(false);
      });
    } catch (err) {
      logFailure('subscribing to Agent Access state', err);
    }
    // The read is asked even when the subscription failed: its answer, or its failure, is what the page shows.
    api.agentAccess
      .getState()
      .then((s) => {
        if (!active) return;
        setState((cur) => cur ?? s);
        setFailed(false);
      })
      .catch((err: unknown) => {
        logFailure('reading Agent Access state', err);
        if (active) setFailed(true);
      });
    return () => {
      active = false;
      off?.();
    };
  }, [attempt]);
  const retry = React.useCallback(() => {
    setFailed(false);
    setAttempt((n) => n + 1);
  }, []);
  return { state, failed: failed && state === null, retry };
}

/**
 * Agent Access state for a caller with nothing to say about a failed read:
 * `null` until the first read lands, or when it failed.
 */
export function useAgentAccessState(): AgentAccessState | null {
  return useAgentAccessRead().state;
}
