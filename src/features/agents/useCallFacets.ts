import React from 'react';
import { api } from '../../api/atelier';
import { logFailure } from '../../utils/rendererLog';
import type { AgentCallFacets } from '@shared/types';
import { useLatest } from '../../commands/useLatest';
import { namesUnseenFacet } from './activityFilters';

const NONE: AgentCallFacets = { connections: [], tools: [] };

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
  const known = useLatest(facets);
  React.useEffect(() => {
    let live = true;
    const read = () =>
      api.agentAccess.listCallFacets().then(
        (found) => {
          if (live) setFacets(found);
        },
        (err: unknown) => logFailure('listing the Agent Read Log facets', err),
      );
    void read();
    let timer: ReturnType<typeof setTimeout> | null = null;
    let unsubscribe: (() => void) | undefined;
    try {
      unsubscribe = api.agentAccess.onCall((call) => {
        if (!live || timer !== null || !namesUnseenFacet(call, known.current)) return;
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
  }, [known]);
  return facets;
}
