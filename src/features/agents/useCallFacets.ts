import React from 'react';
import { api } from '../../api/atelier';
import { logFailure } from '../../utils/rendererLog';
import type { AgentCallFacets } from '@shared/types';
import { namesUnseenFacet } from './activityFilters';

const NONE: AgentCallFacets = { connections: [], tools: [], agents: [] };

/** How long calls naming something new wait before the facets are read again: a burst is one read. */
const REFRESH_MS = 500;

/**
 * The Connections and tools the Agent Read Log holds (X27 §17.7), read when
 * the page opens and again, debounced, once a call comes in that names a tool
 * or a Connection the options lack. A read that fails leaves what was known:
 * at first the filters have the Connections the app holds and no tool to pick.
 */
export function useCallFacets(): AgentCallFacets {
  const [facets, setFacets] = React.useState<AgentCallFacets>(NONE);
  React.useEffect(() => {
    let live = true;
    // What the options hold, set in the same step as the state: a ref mirrored
    // from an effect lags the render, so a call arriving right after a read
    // would be checked against the empty options and read the facets again.
    let known = NONE;
    const read = () =>
      api.agentAccess.listCallFacets().then(
        (found) => {
          if (!live) return;
          known = found;
          setFacets(found);
        },
        (err: unknown) => logFailure('listing the Agent Read Log facets', err),
      );
    void read();
    let timer: ReturnType<typeof setTimeout> | null = null;
    let unsubscribe: (() => void) | undefined;
    try {
      unsubscribe = api.agentAccess.onCall((call) => {
        if (!live || timer !== null || !namesUnseenFacet(call, known)) return;
        timer = setTimeout(() => {
          timer = null;
          void read();
        }, REFRESH_MS);
      });
    } catch (err) {
      logFailure('subscribing to Agent calls', err);
    }
    return () => {
      live = false;
      if (timer !== null) clearTimeout(timer);
      unsubscribe?.();
    };
  }, []);
  return facets;
}
