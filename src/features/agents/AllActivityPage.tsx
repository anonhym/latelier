import { CloseButton, NativeSelect, SegmentedControl } from '@mantine/core';
import { themeVars } from '../../theme/themeVars';
import type { AgentAccessState, AgentCallOutcomeFilter, AgentCallRow, ConnectionSummary } from '@shared/types';
import { agentOptions, connectionOptions, toolOptions } from './activityFilters';
import { shortId, type QuerySeed } from './activityRow';
import { ActivityTable } from './ActivityTable';
import type { AgentsPage, AgentsPageView } from './agentsPage';
import { asSinceWindow, SINCE_OPTIONS } from './agentsTime';
import { useCallFacets } from './useCallFacets';

const T = themeVars;

type ActivityPage = Extract<AgentsPage, { kind: 'activity' }>;

const OUTCOMES: Array<{ value: AgentCallOutcomeFilter; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'ok', label: 'OK' },
  { value: 'refused', label: 'Refused' },
  { value: 'failed', label: 'Failed' },
];

/**
 * All activity (X30 §5.1, §19.6): the whole Agent Read Log, as a session's
 * Activity, with filters for Agent, Connection, tool, outcome and time, and a
 * chip for the one session or collection it was opened on. It fills the page.
 */
export function AllActivityPage({
  page,
  state,
  connections,
  onNavigate,
  onRefine,
  onOpenQuery,
  view,
  onViewChange,
}: {
  page: ActivityPage;
  state: AgentAccessState;
  connections: ConnectionSummary[];
  onNavigate: (page: AgentsPage) => void;
  /** A filter changed: the same page, changed in place. */
  onRefine?: (page: AgentsPage) => void;
  onOpenQuery: (seed: QuerySeed) => void;
  view?: AgentsPageView;
  onViewChange?: (patch: Partial<AgentsPageView>) => void;
}) {
  const outcome = page.outcome ?? 'all';
  // The filters live in the page, so the tab keeps them for the run. A filter changed is a new list: the linked call is let go.
  const set = (patch: Partial<ActivityPage>) => (onRefine ?? onNavigate)({ ...page, ...patch, callId: undefined, seekNonce: undefined });
  const facets = useCallFacets();
  const agentChoices = agentOptions(facets.agents, state.tokens, page.tokenId);
  const connectionChoices = connectionOptions(facets.connections, connections, page.connectionId);
  const toolChoices = toolOptions(facets.tools, page.tool);
  const openSession = (row: AgentCallRow) => {
    if (row.sessionId === null) return;
    onNavigate({ kind: 'session', sessionId: row.sessionId, agentName: row.tokenName, where: row.clientName, tokenId: row.tokenId });
  };
  const namespace = [page.database, page.collection].filter(Boolean).join('.');
  return (
    <div data-testid="agents-page-activity" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: themeVars.gapLg }}>
      <h1 style={{ margin: 0, fontSize: T.fsLg, fontWeight: 600 }}>All activity</h1>
      <div style={{ display: 'flex', gap: themeVars.gapMd, alignItems: 'flex-end', flexWrap: 'wrap' }}>
        <NativeSelect
          size="xs"
          label="Agent"
          value={page.tokenId ?? ''}
          data={[{ value: '', label: 'Every Agent' }, ...agentChoices]}
          onChange={(e) => set({ tokenId: e.currentTarget.value || undefined })}
        />
        <NativeSelect
          size="xs"
          label="Connection"
          value={page.connectionId ?? ''}
          data={[{ value: '', label: 'Every Connection' }, ...connectionChoices]}
          // A database and collection belong to the Connection they were chosen on.
          onChange={(e) => set({ connectionId: e.currentTarget.value || undefined, database: undefined, collection: undefined })}
        />
        <NativeSelect
          size="xs"
          label="Tool"
          value={page.tool ?? ''}
          data={[{ value: '', label: 'Every tool' }, ...toolChoices]}
          onChange={(e) => set({ tool: e.currentTarget.value || undefined })}
        />
        <div>
          <div id="activity-outcome-label" style={{ fontSize: T.fsSm, fontWeight: 500, marginBottom: 2 }}>
            Outcome
          </div>
          <SegmentedControl
            size="xs"
            aria-labelledby="activity-outcome-label"
            value={outcome}
            data={OUTCOMES}
            onChange={(v) => set({ outcome: v as AgentCallOutcomeFilter })}
          />
        </div>
        <NativeSelect
          size="xs"
          label="Time"
          value={page.since ?? ''}
          data={SINCE_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
          onChange={(e) => set({ since: asSinceWindow(e.currentTarget.value) })}
        />
        {namespace && (
          <Chip testId="activity-namespace" text={namespace} closeLabel={`Show every collection, not only ${namespace}`} onClose={() => set({ database: undefined, collection: undefined })} />
        )}
        {page.sessionId && (
          <Chip
            testId="activity-session"
            text={`Session ${shortId(page.sessionId)}`}
            closeLabel={`Show every session, not only ${shortId(page.sessionId)}`}
            onClose={() => set({ sessionId: undefined })}
          />
        )}
      </div>
      <section
        aria-label="Agent Read Log"
        style={{ flex: 1, minHeight: 240, display: 'flex', flexDirection: 'column', background: T.surface, border: `1px solid ${T.border}`, borderRadius: T.r, minWidth: 0 }}
      >
        <ActivityTable
          fill
          showAgent
          filter={{
            outcome,
            ...(page.tokenId ? { tokenId: page.tokenId } : {}),
            ...(page.connectionId ? { connectionId: page.connectionId } : {}),
            ...(page.database ? { database: page.database } : {}),
            ...(page.collection ? { collection: page.collection } : {}),
            ...(page.sessionId ? { sessionId: page.sessionId } : {}),
            ...(page.tool ? { tool: page.tool } : {}),
            ...(page.since ? { within: page.since } : {}),
          }}
          initialOpenRowId={view?.openRowId}
          seekCallId={page.callId}
          seekNonce={page.seekNonce}
          initialScrollTop={view?.tableScrollTop}
          onViewChange={onViewChange}
          onOpenQuery={onOpenQuery}
          onOpenSession={openSession}
          empty="No Agent call matches these filters."
        />
      </section>
    </div>
  );
}

/** A filter the page was opened with, shown as a chip with a button that lets it go. */
function Chip({ testId, text, closeLabel, onClose }: { testId: string; text: string; closeLabel: string; onClose: () => void }) {
  return (
    <span
      data-testid={testId}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: themeVars.gapXs,
        fontSize: T.fsSm,
        padding: '2px 4px 2px 8px',
        borderRadius: 10,
        border: `1px solid ${T.accentBorder}`,
        background: T.accentSoft,
        color: T.accentInk,
      }}
    >
      <span style={{ overflowWrap: 'anywhere' }}>{text}</span>
      <CloseButton size="xs" aria-label={closeLabel} onClick={onClose} />
    </span>
  );
}
