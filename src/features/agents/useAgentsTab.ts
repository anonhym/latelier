import React from 'react';
import { activityFiltersOf, HOME_PAGE, restoreActivityFilters, viewKey, withView, type AgentsPage, type AgentsPageView, type AgentsPageViews } from './agentsPage';
import { DEFAULT_AGENT_CLIENT } from '../agentAccess/agentClients';
import { stepConnectDrafts, type ConnectDrafts, type ConnectPanelAction } from './connectPanel';

/**
 * The one Agents tab (X30 §4, W01 §15). Renderer-only: it is never sent to
 * `tabs:*` and never stored, so the stored tabs' focus (`tabs.activeId`) is
 * left as it was while this tab is in front. That is what restores the last
 * focused stored tab after a quit with this one focused.
 */
export interface AgentsTabState {
  open: boolean;
  focused: boolean;
  /** The page it shows, or showed last in this run. */
  page: AgentsPage;
  /** The Connect an Agent panels of this run (X30 §6), which outlive the panel's mount. */
  connectDrafts: ConnectDrafts;
  /** How each page was left (sort, filters, open call, scroll), for the life of the tab; see `viewKey`. */
  views: AgentsPageViews;
}

export interface AgentsTabApi extends AgentsTabState {
  /** Opens it, or brings it forward, on `page`, or on the page it last showed. */
  show: (page?: AgentsPage) => void;
  /** Lets a stored tab come forward; the Agents tab stays in the strip. */
  unfocus: () => void;
  close: () => void;
  /** Changes the page's own filters in place: unlike `show`, a cleared filter is not read as "where it was left". */
  refine: (page: AgentsPage) => void;
  /** Records part of how a page is left, to restore on return. */
  setView: (key: string, patch: Partial<AgentsPageView>) => void;
  /**
   * Steps one Connect panel. A new Agent's first copy moves its panel under
   * the new token, and a Connect page still showing it follows, so a second
   * Copy regenerates that Agent's token whatever happened in between.
   */
  connectAction: (tokenId: string | undefined, action: ConnectPanelAction) => void;
}

const CLOSED: AgentsTabState = { open: false, focused: false, page: HOME_PAGE, connectDrafts: new Map(), views: new Map() };

export function useAgentsTab(): AgentsTabApi {
  const [state, setState] = React.useState<AgentsTabState>(CLOSED);
  const landings = React.useRef(0);
  const show = React.useCallback((requested?: AgentsPage) => {
    // Each landing of a call link is stamped, so the same link twice still reads as a new ask.
    const page = requested?.kind === 'activity' && requested.callId !== undefined ? { ...requested, seekNonce: ++landings.current } : requested;
    setState((s) => {
      // Reconnecting an Agent starts its panel over: an earlier copy's ticks would read as this one's.
      let drafts = s.connectDrafts;
      if (page?.kind === 'connect' && page.tokenId !== undefined && drafts.has(page.tokenId)) {
        const fresh = new Map(drafts);
        fresh.delete(page.tokenId);
        drafts = fresh;
      }
      const next = restoreActivityFilters(page ?? s.page, s.views.get('activity')?.filters);
      return { ...s, open: true, focused: true, page: next, connectDrafts: drafts, views: rememberFilters(s.views, next) };
    });
  }, []);
  const refine = React.useCallback((page: AgentsPage) => {
    setState((s) => ({ ...s, page, views: rememberFilters(s.views, page) }));
  }, []);
  const setView = React.useCallback((key: string, patch: Partial<AgentsPageView>) => {
    setState((s) => {
      const views = withView(s.views, key, patch);
      return views === s.views ? s : { ...s, views };
    });
  }, []);
  const unfocus = React.useCallback(() => {
    setState((s) => (s.focused ? { ...s, focused: false } : s));
  }, []);
  const close = React.useCallback(() => {
    // The page it showed is kept: the next switch to Agents opens it there.
    setState((s) => ({ ...s, open: false, focused: false }));
  }, []);
  const connectAction = React.useCallback((tokenId: string | undefined, action: ConnectPanelAction) => {
    setState((s) => {
      const { drafts, created } = stepConnectDrafts(s.connectDrafts, tokenId, action, DEFAULT_AGENT_CLIENT);
      const follows = created !== null && s.page.kind === 'connect' && s.page.tokenId === undefined;
      return { ...s, connectDrafts: drafts, page: follows ? { kind: 'connect', tokenId: created } : s.page };
    });
  }, []);
  return React.useMemo(
    () => ({ ...state, show, unfocus, close, refine, setView, connectAction }),
    [state, show, unfocus, close, refine, setView, connectAction],
  );
}

/**
 * All activity's filters as the page now has them, kept so a bare link to it can bring them back. A page that
 * names a call carries no filters by design (so none can hide the call), which is not the user clearing them.
 */
function rememberFilters(views: AgentsPageViews, page: AgentsPage): AgentsPageViews {
  return page.kind === 'activity' && page.callId === undefined ? withView(views, viewKey(page), { filters: activityFiltersOf(page) }) : views;
}
