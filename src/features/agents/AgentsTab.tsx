import React, { type ReactNode } from 'react';
import { Button } from '@mantine/core';
import { ScrollRestore } from './scrollRestore';
import { themeVars } from '../../theme/themeVars';
import type { AgentAccessState, ConnectionSummary } from '@shared/types';
import type { QuerySeed } from './activityRow';
import { AgentPage } from './AgentPage';
import { AgentsBreadcrumb } from './AgentsBreadcrumb';
import { viewKey, type AgentsCrumb, type AgentsPage, type AgentsPageView, type AgentsPageViews } from './agentsPage';
import { AgentsHome } from './AgentsHome';
import { AllActivityPage } from './AllActivityPage';
import { ConnectAgentPanel } from './ConnectAgentPanel';
import type { ConnectDrafts, ConnectPanelAction } from './connectPanel';
import { CollectionLinksContext, type CollectionLinks, type CollectionTarget } from './collectionLinks';
import type { ConnectionActivity } from './homeModel';
import { SessionPage } from './SessionPage';
import { SetupCapabilities } from './SetupCapabilities';

const T = themeVars;

/** How long a page's content may take to arrive before its scroll is no longer restored. */
const RESTORE_WINDOW_MS = 3000;

/**
 * The body of the one Agents tab (X30 §4–§7): routes its page.
 */
export function AgentsTab({
  page,
  state,
  stateFailed = false,
  onRetryState,
  connections,
  onNavigate,
  onRefine,
  views,
  onViewChange,
  openConnection,
  connectDrafts,
  onConnectAction,
  activity,
  onRetryActivity,
  onOpenQuery,
  onOpenCollection,
  breadcrumb = null,
}: {
  page: AgentsPage;
  /** Null until the first read of Agent Access lands. */
  state: AgentAccessState | null;
  /** The first read of Agent Access failed: say so, with Retry, instead of Loading… forever. */
  stateFailed?: boolean;
  onRetryState?: () => void;
  connections: ConnectionSummary[];
  onNavigate: (page: AgentsPage) => void;
  /** All activity's own filter changes: the page it is on, changed in place. */
  onRefine: (page: AgentsPage) => void;
  /** How each page was left, and where a page records it (X30 §5). */
  views: AgentsPageViews;
  onViewChange: (key: string, patch: Partial<AgentsPageView>) => void;
  openConnection: (id: string) => void;
  /** Held above the tab: the Connect panels of this run, and what the Read Log says per Connection. */
  connectDrafts: ConnectDrafts;
  onConnectAction: (tokenId: string | undefined, action: ConnectPanelAction) => void;
  activity: ReadonlyMap<string, ConnectionActivity>;
  /** Reads one Connection's recent calls again after a failed read. */
  onRetryActivity: (connectionId: string) => void;
  /** Open as query: fills a tab with an Agent's query and never runs it. */
  onOpenQuery: (seed: QuerySeed) => void;
  /** Opens a collection's tab from a call or a Proposal; offered only on a Connection that is open. */
  onOpenCollection: (target: CollectionTarget) => void;
  /** The page's own header: `Agents › {page}`, each crumb but the last opening its page (X30 §19.8). */
  breadcrumb?: readonly AgentsCrumb[] | null;
}) {
  const links = React.useMemo<CollectionLinks>(
    () => ({
      open: onOpenCollection,
      isConnectionOpen: (id) => connections.some((c) => c.id === id && c.status === 'connected'),
    }),
    [onOpenCollection, connections],
  );
  let body: ReactNode;
  const key = viewKey(page);
  const view = views.get(key);
  const onPageView = React.useCallback((patch: Partial<AgentsPageView>) => onViewChange(key, patch), [onViewChange, key]);
  if (!state && stateFailed) {
    body = (
      <div role="alert" style={{ display: 'flex', alignItems: 'center', gap: themeVars.gapSm, fontSize: T.fsMd, color: T.redText }}>
        <span>Could not read Agent Access state.</span>
        <Button size="compact-xs" variant="default" onClick={onRetryState}>
          Retry
        </Button>
      </div>
    );
  } else if (!state) {
    body = <div style={{ color: T.textMuted, fontSize: T.fsMd }}>Loading…</div>;
  } else {
    switch (page.kind) {
      case 'home':
        body = (
          <AgentsHome
            // Keyed: a Review from a toast opens its Proposal even when Home is already showing.
            key={page.proposalId ?? ''}
            state={state}
            connections={connections}
            activity={activity}
            onRetryActivity={onRetryActivity}
            onNavigate={onNavigate}
            openConnection={openConnection}
            onOpenQuery={onOpenQuery}
            reviewProposalId={page.proposalId ?? null}
          />
        );
        break;
      case 'connect':
        body = (
          <ConnectAgentPanel
            state={state}
            tokenId={page.tokenId}
            drafts={connectDrafts}
            onAction={onConnectAction}
            onNavigate={onNavigate}
          />
        );
        break;
      case 'setup':
        body = <SetupCapabilities state={state} />;
        break;
      case 'session':
        // Keyed by session, so a page's own state (a Proposal opened for review) is the session's.
        body = (
          <SessionPage
            key={`${page.sessionId}\u0000${page.proposalId ?? ''}`}
            page={page}
            state={state}
            openConnection={openConnection}
            onOpenQuery={onOpenQuery}
            onNavigate={onNavigate}
            view={view}
            onViewChange={onPageView}
          />
        );
        break;
      case 'agent':
        body = <AgentPage key={page.tokenId} page={page} state={state} onNavigate={onNavigate} view={view} onViewChange={onPageView} />;
        break;
      case 'activity':
        body = (
          <AllActivityPage
            page={page}
            state={state}
            connections={connections}
            onNavigate={onNavigate}
            onRefine={onRefine}
            onOpenQuery={onOpenQuery}
            view={view}
            onViewChange={onPageView}
          />
        );
    }
  }
  // All activity is a table that fills the page and scrolls itself; every other page scrolls the panel.
  const fills = state !== null && page.kind === 'activity';
  const panel = React.useRef<HTMLDivElement>(null);
  const ready = state !== null;
  const savedTop = view?.scrollTop ?? 0;
  const savedRef = React.useRef(savedTop);
  React.useLayoutEffect(() => {
    savedRef.current = savedTop;
  });
  // A page that scrolls the panel is put back where it was left. Its content often arrives later (an Agent's
  // sessions are read after it mounts), so the restore tries again as the content's height changes, until
  // it gets there, a few seconds pass, or the user scrolls. The scroll is recorded as the page is left (the
  // tab unmounts when another tab comes forward, which runs this too), not on every wheel tick.
  React.useLayoutEffect(() => {
    const el = panel.current;
    if (!el || fills || !ready) return;
    // A page with nothing saved starts at the top, not where the page before it was scrolled to.
    el.scrollTop = 0;
    const restore = new ScrollRestore(savedRef.current);
    restore.attempt(el);
    const track = () => restore.onScroll(el);
    el.addEventListener('scroll', track);
    const grown = new ResizeObserver(() => restore.attempt(el));
    if (el.firstElementChild) grown.observe(el.firstElementChild);
    const giveUp = setTimeout(() => restore.attempt(el, { settled: true }), RESTORE_WINDOW_MS);
    return () => {
      clearTimeout(giveUp);
      grown.disconnect();
      el.removeEventListener('scroll', track);
      onViewChange(key, { scrollTop: restore.position });
    };
  }, [key, fills, ready, onViewChange]);
  return (
    <div
      ref={panel}
      role="tabpanel"
      aria-label="Agents"
      data-testid="agents-tab-panel"
      style={{ flex: 1, minHeight: 0, overflow: fills ? 'hidden' : 'auto', background: T.bg, ...(fills ? { display: 'flex', flexDirection: 'column' } : {}) }}
    >
      <div style={{ padding: '22px 28px', boxSizing: 'border-box', ...(fills ? { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' } : {}) }}>
        {breadcrumb && (
          <div style={{ marginBottom: 16, flexShrink: 0 }}>
            <AgentsBreadcrumb crumbs={breadcrumb} onNavigate={onNavigate} />
          </div>
        )}
        <CollectionLinksContext.Provider value={links}>{body}</CollectionLinksContext.Provider>
      </div>
    </div>
  );
}
