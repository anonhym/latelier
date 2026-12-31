import React from 'react';
import { Button, Switch, TextInput, Tooltip, UnstyledButton, VisuallyHidden } from '@mantine/core';
import { IconPlus } from '@tabler/icons-react';
import { api, getErrorMessage } from '../../api/atelier';
import { notify } from '../../theme/notifications';
import { themeVars } from '../../theme/themeVars';
import type { AgentAccessState, ConnectionSummary } from '@shared/types';
import { AGENT_ACCESS_COPY, privilegeText } from '../agentAccess/agentAccessCopy';
import { shareWithAgents, stopSharingWithAgents } from '../agentAccess/useShareWithAgents';
import type { AgentsPage } from './agentsPage';
import { connectionRows, filterConnectionRows, homeStatusLine, nextSort, sortConnectionRows, type ConnectionSort, type ConnectionSortKey, privilegePill, setupSteps, showSetup, type ConnectionActivity, type ConnectionRow, type SetupStep, type StatusTone } from './homeModel';
import { dismissRequests } from './dismissRequests';
import type { QuerySeed } from './activityRow';
import { laterItems, needsYouItems, type ProposalItem } from './needsYou';
import { useOpenNoteProposals } from './noteProposalStore';
import { useOpenProposals } from './proposalStore';
import { useUnreviewedNotes } from './unreviewedNotesStore';
import { NeedsYouList } from './NeedsYouList';
import { AgentAccessToggle } from './SetupCapabilities';
import { useAnySessionEver } from './useAnySessionEver';
import { useNow } from './useNow';
import { useTimeZone } from '../../state/timeZone';

const T = themeVars;

const COLUMNS = 'minmax(0,1.4fr) 92px 130px minmax(0,1.2fr) 120px 110px';

function pillColors(tone: StatusTone): React.CSSProperties {
  if (tone === 'ok') return { background: T.greenSoft, borderColor: T.greenBorder, color: T.greenText };
  if (tone === 'warn') return { background: T.warnSoft, borderColor: T.warnBorder, color: T.warnText };
  return { background: 'transparent', borderColor: T.borderMed, color: T.textMuted };
}

function Pill({ label, tone, title }: { label: string; tone: StatusTone; title?: string }) {
  return (
    <span
      title={title}
      style={{
        fontSize: T.fsXs,
        borderRadius: 10,
        padding: '2px 8px',
        border: '1px solid',
        whiteSpace: 'nowrap',
        display: 'inline-flex',
        alignItems: 'center',
        ...pillColors(tone),
      }}
    >
      {label}
    </span>
  );
}

function card(): React.CSSProperties {
  return { background: T.surface, border: `1px solid ${T.border}`, borderRadius: T.r };
}

/** The first-run checklist (X30 §5.1). */
function SetupChecklist({
  steps,
  onEnable,
  onShare,
  onConnect,
}: {
  steps: SetupStep[];
  onEnable: () => void;
  onShare: () => void;
  onConnect: () => void;
}) {
  const action: Record<SetupStep['id'], () => void> = { enable: onEnable, share: onShare, connect: onConnect };
  return (
    <section aria-labelledby="agents-setup-heading" data-testid="agents-setup" style={{ ...card(), padding: '12px 16px' }}>
      <h2 id="agents-setup-heading" style={{ margin: '0 0 8px', fontSize: T.fsMd, fontWeight: 600 }}>
        Setup
      </h2>
      <ol style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: themeVars.gapSm }}>
        {steps.map((step, i) => (
          <li
            key={step.id}
            data-testid={`agents-setup-${step.id}`}
            data-done={step.done || undefined}
            style={{ display: 'flex', alignItems: 'center', gap: themeVars.gapSm, fontSize: T.fsMd }}
          >
            <span
              aria-hidden
              style={{
                width: 22,
                height: 22,
                borderRadius: 11,
                flexShrink: 0,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: T.fsXs,
                fontWeight: 600,
                boxSizing: 'border-box',
                ...(step.done
                  ? { background: T.greenDot, color: '#fff' }
                  : { border: `1.5px solid ${T.accent}`, background: T.accentSoft, color: T.accentInk }),
              }}
            >
              {step.done ? '✓' : i + 1}
            </span>
            <span style={{ color: step.done ? T.textMuted : T.text }}>
              {step.label}
              <VisuallyHidden>{step.done ? ' (done)' : ' (to do)'}</VisuallyHidden>
            </span>
            {!step.done && (
              <Button size="compact-xs" variant="default" style={{ marginLeft: 'auto' }} onClick={action[step.id]}>
                {step.label}
              </Button>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}

function SortHeader({
  label,
  sortKey,
  sort,
  onSort,
}: {
  label: string;
  sortKey: ConnectionSortKey;
  sort: ConnectionSort | null;
  onSort: (key: ConnectionSortKey) => void;
}) {
  const active = sort?.key === sortKey ? sort.dir : null;
  return (
    <span role="columnheader" aria-sort={active === 'asc' ? 'ascending' : active === 'desc' ? 'descending' : 'none'}>
      <UnstyledButton
        onClick={() => onSort(sortKey)}
        aria-label={`Sort by ${label}`}
        style={{ font: 'inherit', color: active ? T.text : 'inherit', fontWeight: 'inherit' }}
      >
        {label}
        {active ? (active === 'asc' ? ' ↑' : ' ↓') : ''}
      </UnstyledButton>
    </span>
  );
}

function ConnectionTableRow({
  row,
  onShared,
  onOpen,
  onActivity,
  onRetryActivity,
}: {
  row: ConnectionRow;
  onShared: (row: ConnectionRow, shared: boolean) => void;
  onOpen: (id: string) => void;
  /** Opens All activity for this Connection. */
  onActivity: (id: string) => void;
  onRetryActivity: (id: string) => void;
}) {
  const asked = row.askedBy.length > 0;
  const pill = privilegePill(row.privilege);
  const cantShare = !row.shared && !row.open;
  return (
    <div
      role="row"
      data-testid="agents-connection-row"
      data-connection-id={row.id}
      data-requested={asked || undefined}
      style={{
        display: 'grid',
        gridTemplateColumns: COLUMNS,
        alignItems: 'center',
        gap: themeVars.gapMd,
        padding: '0 16px',
        minHeight: 44,
        borderTop: `1px solid ${T.border}`,
        fontSize: T.fsMd,
        background: asked ? T.warnSoft : undefined,
      }}
    >
      <span role="cell" style={{ display: 'flex', alignItems: 'center', gap: themeVars.gapSm, minWidth: 0 }}>
        <span
          role="img"
          aria-label={row.open ? 'Open' : 'Not open'}
          style={
            row.open
              ? { width: 8, height: 8, borderRadius: 4, background: T.greenDot, flexShrink: 0 }
              : { width: 8, height: 8, borderRadius: 4, border: `1.5px solid ${T.textGhost}`, boxSizing: 'border-box', flexShrink: 0 }
          }
        />
        <span title={row.name} style={{ fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {row.name}
        </span>
        {row.shared && pill && <Pill label={pill.label} tone={pill.tone} title={privilegeText(row.privilege)} />}
      </span>
      <span role="cell">
        <Tooltip label={AGENT_ACCESS_COPY.openFirst} disabled={!cantShare} withArrow>
          <span style={{ display: 'inline-flex' }}>
            <Switch
              size="xs"
              aria-label={`Share ${row.name} with Agents`}
              checked={row.shared}
              disabled={cantShare}
              onChange={(e) => onShared(row, e.currentTarget.checked)}
            />
          </span>
        </Tooltip>
      </span>
      <span role="cell">
        <Pill label={row.status} tone={row.tone} />
      </span>
      <span
        role="cell"
        style={{ color: asked ? T.warnText : row.usedNowBy === '—' ? T.textGhost : T.textMuted, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
        title={asked ? `Asked for by ${row.askedBy.join(', ')}` : row.usedNowBy}
      >
        {asked ? `Asked for by ${row.askedBy.join(', ')}` : row.usedNowBy}
      </span>
      <span role="cell" style={{ color: T.textGhost, whiteSpace: 'nowrap' }}>
        {row.hasCall ? (
          <UnstyledButton
            aria-label={`${row.lastCall}: show ${row.name} in All activity`}
            title={`Show ${row.name} in All activity`}
            onClick={() => onActivity(row.id)}
            style={{ font: 'inherit', color: 'inherit', textDecoration: 'underline', textUnderlineOffset: 2 }}
          >
            {row.lastCall}
          </UnstyledButton>
        ) : (
          row.lastCall
        )}
        {row.lastCallFailed && (
          <Button
            size="compact-xs"
            variant="default"
            aria-label={`Could not read the last call of ${row.name}: retry`}
            style={{ marginLeft: 6 }}
            onClick={() => onRetryActivity(row.id)}
          >
            Retry
          </Button>
        )}
      </span>
      <span role="cell" style={{ textAlign: 'right' }}>
        {row.showOpen && (
          <Button size="compact-xs" variant="light" aria-label={`Open ${row.name}`} onClick={() => onOpen(row.id)}>
            Open
          </Button>
        )}
      </span>
    </div>
  );
}

/**
 * Agents Home (X30 §5.1): the status line, the checklist on first run, Needs
 * you, and every saved Connection with what Agents can reach of it.
 */
export function AgentsHome({
  state,
  connections,
  activity,
  onRetryActivity,
  onNavigate,
  openConnection,
  onOpenQuery,
  reviewProposalId = null,
}: {
  state: AgentAccessState;
  connections: ConnectionSummary[];
  /** Last Agent call and recent callers per Connection, kept above the tab for the run. */
  activity: ReadonlyMap<string, ConnectionActivity>;
  /** Reads a Connection's recent calls again after a failed read. */
  onRetryActivity: (connectionId: string) => void;
  onNavigate: (page: AgentsPage) => void;
  openConnection: (id: string) => void;
  /** Fills a tab with an Agent's query, never run: Open as query's path, which a Query request's Open takes (X30 §20). */
  onOpenQuery: (seed: QuerySeed) => void;
  /** A Proposal to open for review on arrival. */
  reviewProposalId?: string | null;
}) {
  const now = useNow();
  const timeZone = useTimeZone();
  const accessId = React.useId();
  const tableRef = React.useRef<HTMLElement>(null);
  const anySessionEver = useAnySessionEver(state.sessions.length);

  const steps = setupSteps({
    enabled: state.enabled,
    anyShared: connections.some((c) => c.shareWithAgents),
    anySessionEver,
  });
  const allRows = connectionRows({ connections, state, activity, now, timeZone });
  const [query, setQuery] = React.useState('');
  const [sort, setSort] = React.useState<ConnectionSort | null>(null);
  const rows = sortConnectionRows(filterConnectionRows(allRows, query), sort);
  const proposals = useOpenProposals().list;
  const noteProposals = useOpenNoteProposals().list;
  const unreviewed = useUnreviewedNotes();
  const items = needsYouItems(state, now, timeZone, proposals, state.sessions, {
    noteProposals,
    unreviewedNotes: unreviewed.list,
    unreadableUnreviewed: unreviewed.unreadable,
  });
  const later = laterItems(proposals, now, timeZone, state.sessions, noteProposals);
  // Review opens a Proposal in its first backer's session page; one whose session was not kept opens here.
  const [reviewing, setReviewing] = React.useState<string | null>(reviewProposalId);
  const review = (item: ProposalItem) => {
    if (item.sessionId === null) {
      setReviewing((id) => (id === item.proposal.id ? null : item.proposal.id));
      return;
    }
    const tokenId = item.proposal.backers[0]?.tokenId ?? null;
    onNavigate({ kind: 'session', sessionId: item.sessionId, agentName: item.agent, tokenId, proposalId: item.proposal.id });
  };

  const enable = () =>
    void api.agentAccess.requestEnable().catch((err: unknown) => notify.error(getErrorMessage(err, 'Could not turn on Agent Access.')));

  return (
    <div data-testid="agents-home" style={{ display: 'flex', flexDirection: 'column', gap: themeVars.gapLg }}>
      <div style={{ display: 'flex', alignItems: 'flex-end', gap: themeVars.gapMd, flexWrap: 'wrap' }}>
        <div style={{ minWidth: 0 }}>
          <h1 style={{ margin: 0, fontSize: T.fsLg, fontWeight: 600 }}>Agents</h1>
          <div data-testid="agents-status-line" style={{ fontSize: T.fsMd, color: T.textMuted, marginTop: 3 }}>
            {homeStatusLine(state)}
          </div>
        </div>
        <div style={{ marginLeft: 'auto', display: 'flex', gap: themeVars.gapXs, alignItems: 'center' }}>
          {/* The stop-all switch, where the user already is: off needs no confirmation. */}
          <span data-testid="agents-home-access" style={{ display: 'inline-flex', alignItems: 'center', gap: themeVars.gapSm, marginRight: themeVars.gapSm }}>
            <label htmlFor={accessId} style={{ fontSize: T.fsMd, cursor: 'pointer' }}>
              {AGENT_ACCESS_COPY.switchLabel}
            </label>
            <AgentAccessToggle state={state} id={accessId} />
          </span>
          <Button size="xs" variant="default" onClick={() => onNavigate({ kind: 'activity' })}>
            All activity
          </Button>
          <Button size="xs" leftSection={<IconPlus size={12} />} onClick={() => onNavigate({ kind: 'connect' })}>
            Connect an Agent
          </Button>
        </div>
      </div>

      {showSetup(steps) && (
        <SetupChecklist
          steps={steps}
          onEnable={enable}
          onShare={() => {
            tableRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
            tableRef.current?.focus();
          }}
          onConnect={() => onNavigate({ kind: 'connect' })}
        />
      )}

      <NeedsYouList
        items={items}
        later={later}
        reviewing={reviewing}
        handlers={{
          onOpenConnection: openConnection,
          onNotNow: (items) => dismissRequests(items),
          onReview: review,
          // Review goes to the session page; only one whose session was not kept opens here.
          reviewsInPlace: (item) => item.sessionId === null,
          onOpenQuery,
        }}
      />

      <section
        ref={tableRef}
        tabIndex={-1}
        aria-labelledby="agents-connections-heading"
        data-testid="agents-connections"
        style={{ ...card(), outline: 'none' }}
      >
        <div style={{ display: 'flex', alignItems: 'center', padding: '12px 16px 6px' }}>
          <h2 id="agents-connections-heading" style={{ margin: 0, fontSize: T.fsMd, fontWeight: 600 }}>
            Connections Agents can reach
          </h2>
          {allRows.length > 1 && (
            <TextInput
              size="xs"
              aria-label="Filter connections"
              placeholder="Filter connections"
              value={query}
              onChange={(e) => setQuery(e.currentTarget.value)}
              style={{ marginLeft: 'auto', width: 220 }}
            />
          )}
        </div>
        <div role="table" aria-labelledby="agents-connections-heading">
          <div
            role="row"
            style={{
              display: 'grid',
              gridTemplateColumns: COLUMNS,
              gap: themeVars.gapMd,
              padding: '0 16px',
              minHeight: 32,
              alignItems: 'center',
              fontSize: T.fsSm,
              color: T.textGhost,
              fontWeight: 500,
            }}
          >
            <SortHeader label="Connection" sortKey="name" sort={sort} onSort={(k) => setSort((cur) => nextSort(cur, k))} />
            <span role="columnheader">Shared</span>
            <SortHeader label="Status" sortKey="status" sort={sort} onSort={(k) => setSort((cur) => nextSort(cur, k))} />
            <span role="columnheader">Used now by</span>
            <SortHeader label="Last Agent call" sortKey="lastCall" sort={sort} onSort={(k) => setSort((cur) => nextSort(cur, k))} />
            <span role="columnheader">
              <VisuallyHidden>Action</VisuallyHidden>
            </span>
          </div>
          {rows.length === 0 && allRows.length > 0 && (
            <div role="row" style={{ padding: '12px 16px', borderTop: `1px solid ${T.border}`, color: T.textGhost, fontSize: T.fsMd }}>
              <span role="cell">No connection matches “{query.trim()}”.</span>
            </div>
          )}
          {rows.map((row) => (
            <ConnectionTableRow
              key={row.id}
              row={row}
              onShared={(r, shared) => void (shared ? shareWithAgents(r.id) : stopSharingWithAgents(r.id))}
              onOpen={openConnection}
              onActivity={(connectionId) => onNavigate({ kind: 'activity', connectionId })}
              onRetryActivity={onRetryActivity}
            />
          ))}
        </div>
        <div style={{ padding: '10px 16px 12px', fontSize: T.fsSm, color: T.textGhost, borderTop: `1px solid ${T.border}` }}>
          An Agent sees a Connection only while it is shared and open.
        </div>
      </section>
    </div>
  );
}
