import React from 'react';
import { api } from '../../api/atelier';
import { logFailure } from '../../utils/rendererLog';
import type { AgentCallFacets } from '@shared/types';

const NONE: AgentCallFacets = { connections: [], tools: [] };

/**
 * The Connections and tools the Agent Read Log holds (X27 §17.7), read once
 * when the page opens. A read that fails leaves the filters with the
 * Connections the app holds and no tool to pick.
 */
export function useCallFacets(): AgentCallFacets {
  const [facets, setFacets] = React.useState<AgentCallFacets>(NONE);
  React.useEffect(() => {
    let live = true;
    api.agentAccess.listCallFacets().then(
      (found) => {
        if (live) setFacets(found);
      },
      (err: unknown) => logFailure('listing the Agent Read Log facets', err),
    );
    return () => {
      live = false;
    };
  }, []);
  return facets;
}
