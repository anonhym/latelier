import React from 'react';
import { Button, SegmentedControl } from '@mantine/core';
import { api, getErrorMessage } from '../../api/atelier';
import { notify } from '../../theme/notifications';
import { themeVars } from '../../theme/themeVars';
import type { AgentAccessState, AgentCallOutcomeFilter, AgentSessionEndReason } from '@shared/types';
import { endReasonWords, reachedConnections, shortId, type QuerySeed } from './activityRow';
import { ActivityTable } from './ActivityTable';
import { sessionWhere, type AgentsPage, type AgentsPageView } from './agentsPage';
import { dayAndClock, elapsedShort } from './agentsTime';
import { forSession, laterItems, needsYouItems, type ProposalItem } from './needsYou';
import { NeedsYouList } from './NeedsYouList';
import { useOpenNoteProposals } from './noteProposalStore';
import { SessionNotes } from './SessionNotes';
import { useOpenProposals } from './proposalStore';
import { useAgentTokenActions } from './useAgentTokenActions';
import { dismissRequests } from './dismissRequests';
import { useSessionReached, useStoredSession } from './useActivity';
import { useNow } from './useNow';
import { useTimeZone } from '../../state/timeZone';

const T = themeVars;

type SessionPageProps = {
  page: Extract<AgentsPage, { kind: 'session' }>;
  state: AgentAccessState;
  openConnection: (id: string) => void;
  onOpenQuery: (seed: QuerySeed) => void;
  /** Moves to another page: Previous session and Next session, and the page's own details once read. */
  onNavigate: (page: AgentsPage) => void;
  /** How the page was left, and where it records that (X30 §5). */
  view?: AgentsPageView;
  onViewChange?: (patch: Partial<AgentsPageView>) => void;
};

/** What the page knows of a session, live or ended. Every text came from the Agent's side. */
interface SessionView {
  id: string;
  tokenId: string | null;
  tokenName: string | null;
  clientName: string | null;
  clientVersion: string | null;
  folder: string | null;
  startedAt: string;
  endedAt: string | null;
  endReason: AgentSessionEndReason | null;
  callCount: number;
  refusedCount: number;
  failedCount: number;
}

type Tone = 'ok' | 'warn' | 'error' | 'neutral';

const OUTCOME_FILTERS: Array<{ value: AgentCallOutcomeFilter; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'ok', label: 'OK' },
  { value: 'refused', label: 'Refused' },
  { value: 'failed', label: 'Failed' },
];

const NO_CALL_TEXT: Record<AgentCallOutcomeFilter, string> = {
  all: 'No call in this session yet.',
  ok: 'No successful call in this session.',
  refused: 'No refused call in this session.',
  failed: 'No failed call in this session.',
};

function Pill({ children, tone, testId, onClick }: { children: React.ReactNode; tone: Tone; testId?: string; onClick?: () => void }) {
  const colors =
    tone === 'ok'
      ? { background: T.greenSoft, borderColor: T.greenBorder, color: T.greenText }
      : tone === 'warn'
        ? { background: T.warnSoft, borderColor: T.warnBorder, color: T.warnText }
        : tone === 'error'
          ? { background: T.redSoft, borderColor: T.redBorder, color: T.redText }
          : { background: 'transparent', borderColor: T.borderMed, color: T.textMuted };
  const style: React.CSSProperties = { fontSize: T.fsSm, borderRadius: 10, padding: '1px 8px', border: '1px solid', whiteSpace: 'nowrap', ...colors };
  // A pill that goes somewhere is a button: native, so the keyboard reaches it.
  if (onClick) {
    return (
      <button type="button" className="agents-pill-button" data-testid={testId} data-tone={tone} onClick={onClick} style={{ ...style, font: 'inherit', fontSize: T.fsSm, cursor: 'pointer' }}>
        {children}
      </button>
    );
  }
  return (
    <span data-testid={testId} data-tone={tone} style={style}>
      {children}
    </span>
  );
}

function Identity({ label, value, note }: { label: string; value: React.ReactNode; note: string | null }) {
  return (
    <>
      <dt style={{ fontSize: T.fsSm, color: T.textGhost }}>{label}</dt>
      <dd style={{ margin: 0, fontSize: T.fsMd, minWidth: 0, overflowWrap: 'anywhere' }}>
        {value}
        {note && <div style={{ fontSize: T.fsXs, color: T.textGhost }}>{note}</div>}
      </dd>
    </>
  );
}

const when = dayAndClock;

/**
 * A session page (X30 §5.2): who the Agent is and where each fact comes
 * from, the Connections it reached, what needs you from it, and its
 * Activity, live. An ended session's page shows the same, read-only.
 */
export function SessionPage({ page, state, openConnection, onOpenQuery, onNavigate, view, onViewChange }: SessionPageProps) {
  const now = useNow();
  const timeZone = useTimeZone();
  const live = state.sessions.find((s) => s.id === page.sessionId) ?? null;
  // A session that ends while shown is read again from the stored sessions;
  // the row read while it was live stays on screen meanwhile. So is a session
  // that starts: Previous and Next are read with it, and a newer session
  // arriving is what enables Next. The read does not know this page's Agent
  // before it lands, so any other live session counts; one extra read is cheap.
  const others = state.sessions
    .filter((s) => s.id !== page.sessionId)
    .map((s) => s.id)
    .sort((x, y) => x.localeCompare(y))
    .join(',');
  const stored = useStoredSession(page.sessionId, `${live ? 'live' : 'ended'}|${others}`);
  const known: SessionView | null = live ? { ...live, endedAt: null, endReason: null } : stored.row;

  const reachRead = useSessionReached(page.sessionId);
  const reached = reachedConnections(reachRead.reach);

  // A page opened by an id alone (Previous, Next, a toast) learns its Agent, folder and start from the
  // session once read, so the tab's label tells it from the others. Only a difference is sent: no loop.
  const learned = known
    ? {
        agentName: known.tokenName ?? page.agentName,
        where: sessionWhere(known) ?? page.where,
        startedAt: known.startedAt,
        // The breadcrumb's Agent crumb links to this token.
        tokenId: known.tokenId ?? page.tokenId ?? null,
      }
    : null;
  const shown =
    learned !== null &&
    (learned.agentName !== page.agentName ||
      learned.where !== page.where ||
      learned.startedAt !== page.startedAt ||
      learned.tokenId !== (page.tokenId ?? null));
  React.useEffect(() => {
    if (shown && learned) onNavigate({ ...page, ...learned });
    // `learned` is derived from `known` and `page`, which the flag already covers.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown, known?.id, known?.startedAt]);

  const proposals = useOpenProposals().list;
  const noteProposals = useOpenNoteProposals().list;
  const items = forSession(needsYouItems(state, now, timeZone, proposals, state.sessions, { noteProposals }), page.sessionId);
  const later = forSession(laterItems(proposals, now, timeZone, state.sessions, noteProposals), page.sessionId);
  const [reviewing, setReviewing] = React.useState<string | null>(page.proposalId ?? null);
  const [outcome, setOutcome] = React.useState<AgentCallOutcomeFilter>(view?.filters?.outcome ?? 'all');
  React.useEffect(() => onViewChange?.({ filters: { outcome } }), [outcome, onViewChange]);
  const actions = useAgentTokenActions();
  const ended = !live;
  const token = known?.tokenId ? state.tokens.find((t) => t.id === known.tokenId) : undefined;
  const agentName = known?.tokenName ?? page.agentName ?? 'Agent';

  if (!known) {
    if (stored.failed) {
      return (
        <div data-testid="agents-page-session" role="alert" style={{ display: 'flex', alignItems: 'center', gap: themeVars.gapSm, fontSize: T.fsMd, color: T.redText }}>
          <span>Could not load this session.</span>
          <Button size="compact-xs" variant="default" onClick={stored.retry}>
            Retry
          </Button>
        </div>
      );
    }
    return (
      <div data-testid="agents-page-session" style={{ fontSize: T.fsMd, color: T.textMuted }}>
        {stored.done ? 'This session is not in the Agent Read Log any more.' : 'Loading…'}
      </div>
    );
  }
  const step = (id: string | null) => {
    if (id) onNavigate({ kind: 'session', sessionId: id, tokenId: known.tokenId, agentName: known.tokenName });
  };

  const endSession = () =>
    void api.agentAccess.endSession({ sessionId: known.id }).catch((err: unknown) => notify.error(getErrorMessage(err, 'Could not end the session.')));
  const review = (item: ProposalItem) => setReviewing((id) => (id === item.proposal.id ? null : item.proposal.id));
  const client = [known.clientName, known.clientVersion].filter(Boolean).join(' ');

  return (
    <div data-testid="agents-page-session" data-ended={ended || undefined} style={{ display: 'flex', flexDirection: 'column', gap: themeVars.gapLg }}>
      <section
        aria-label="Session"
        data-testid="session-identity"
        style={{ display: 'flex', gap: themeVars.gapXl, padding: '16px 18px', background: T.surface, border: `1px solid ${T.border}`, borderRadius: T.r, flexWrap: 'wrap' }}
      >
        <div style={{ flex: '1 1 320px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: themeVars.gapMd }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: themeVars.gapSm, flexWrap: 'wrap' }}>
            <span
              aria-hidden
              style={
                ended
                  ? { width: 8, height: 8, borderRadius: 4, border: `1.5px solid ${T.textGhost}`, boxSizing: 'border-box' }
                  : { width: 8, height: 8, borderRadius: 4, background: T.greenDot }
              }
            />
            <h1 style={{ margin: 0, fontSize: T.fsLg, fontWeight: 600, overflowWrap: 'anywhere' }}>{agentName}</h1>
            {ended ? <Pill tone="neutral">Ended</Pill> : <Pill tone="ok">Live · {elapsedShort(known.startedAt, now)}</Pill>}
            <Pill tone="neutral" testId="session-counts">
              {known.callCount} {known.callCount === 1 ? 'call' : 'calls'} ·{' '}
              <span data-testid="session-refused" data-tone={known.refusedCount > 0 ? 'warn' : 'neutral'} style={known.refusedCount > 0 ? { color: T.warnText } : undefined}>
                {known.refusedCount} refused
              </span>{' '}
              ·{' '}
              <span data-testid="session-failed" data-tone={known.failedCount > 0 ? 'error' : 'neutral'} style={known.failedCount > 0 ? { color: T.redText } : undefined}>
                {known.failedCount} failed
              </span>
            </Pill>
          </div>
          <dl style={{ display: 'grid', gridTemplateColumns: '118px minmax(0,1fr)', rowGap: themeVars.gapSm, columnGap: themeVars.gapMd, margin: 0 }}>
            <Identity label="Agent" value={agentName} note="your name for this token, checked at connect" />
            <Identity label="Client" value={client || 'not reported'} note="as the client reports it" />
            <Identity
              label="Folder"
              value={known.folder ?? 'not reported'}
              note={known.folder ? 'reported by the bridge' : null}
            />
            <Identity
              label="Session"
              value={
                <span data-testid="session-when">
                  {shortId(known.id)} · connected {when(known.startedAt, now, timeZone)} ·{' '}
                  {known.endedAt ? `ended ${when(known.endedAt, now, timeZone)} · ${endReasonWords(known.endReason)}` : 'live'}
                </span>
              }
              note={null}
            />
            <Identity
              label="Reached"
              value={
                reachRead.failed && reached.length === 0 ? (
                  <span data-testid="session-reached-failed" style={{ color: T.redText }}>
                    could not be read
                  </span>
                ) : reached.length === 0 ? (
                  <span style={{ color: T.textGhost }}>no Connection yet</span>
                ) : (
                  <span style={{ display: 'flex', flexWrap: 'wrap', gap: themeVars.gapXs }}>
                    {reached.map((r) => (
                      <Pill
                        key={r.connectionId}
                        tone={r.tone}
                        testId="session-reached"
                        onClick={() => onNavigate({ kind: 'activity', sessionId: known.id, connectionId: r.connectionId })}
                      >
                        {r.label}
                      </Pill>
                    ))}
                  </span>
                )
              }
              note={null}
            />
          </dl>
          <div style={{ display: 'flex', gap: themeVars.gapXs }}>
            <Button size="compact-xs" variant="default" disabled={!stored.olderId} onClick={() => step(stored.olderId)}>
              Previous session
            </Button>
            <Button size="compact-xs" variant="default" disabled={!stored.newerId} onClick={() => step(stored.newerId)}>
              Next session
            </Button>
          </div>
        </div>
        {!ended && (
          <div style={{ width: 170, display: 'flex', flexDirection: 'column', gap: themeVars.gapSm }}>
            <Button size="xs" variant="default" onClick={endSession}>
              End this session
            </Button>
            {token && (
              <Button
                size="xs"
                variant="outline"
                styles={{ root: { borderColor: T.warnBorder, color: T.warn } }}
                onClick={() => void actions.revoke(token)}
              >
                Revoke {token.name}…
              </Button>
            )}
            <div style={{ fontSize: T.fsXs, color: T.textGhost }}>Revoke ends every session of this Agent and needs a new token.</div>
          </div>
        )}
      </section>

      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) minmax(0,1.15fr)', gap: themeVars.gapLg, alignItems: 'start' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: themeVars.gapLg, minWidth: 0 }}>
          <NeedsYouList
            items={items}
            later={later}
            reviewing={reviewing}
            handlers={{
              onOpenConnection: openConnection,
              onNotNow: (items) => dismissRequests(items),
              onReview: review,
              reviewsInPlace: () => true,
              onOpenQuery,
            }}
          />
          <SessionNotes sessionId={page.sessionId} />
        </div>
        <section aria-labelledby="session-activity-heading" style={{ background: T.surface, border: `1px solid ${T.border}`, borderRadius: T.r, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: themeVars.gapSm, padding: '10px 14px' }}>
            <h2 id="session-activity-heading" style={{ margin: 0, fontSize: T.fsMd, fontWeight: 600 }}>
              Activity <span style={{ color: T.textGhost, fontWeight: 400 }}>this session</span>
            </h2>
            <SegmentedControl
              size="xs"
              aria-label="Outcome"
              data-testid="activity-outcome"
              style={{ marginLeft: 'auto' }}
              value={outcome}
              data={OUTCOME_FILTERS}
              onChange={(v) => setOutcome(v as AgentCallOutcomeFilter)}
            />
          </div>
          <ActivityTable
            filter={{ sessionId: page.sessionId, outcome }}
            initialOpenRowId={view?.openRowId}
            initialScrollTop={view?.tableScrollTop}
            onViewChange={onViewChange}
            onOpenQuery={onOpenQuery}
            empty={NO_CALL_TEXT[outcome]}
          />
        </section>
      </div>
    </div>
  );
}
