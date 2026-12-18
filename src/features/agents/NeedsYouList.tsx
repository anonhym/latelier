import React from 'react';
import { Button, UnstyledButton } from '@mantine/core';
import { IconChevronDown, IconChevronRight, IconCode, IconLink, IconPlugConnectedX } from '@tabler/icons-react';
import { themeVars } from '../../theme/themeVars';
import { DECLINE, MOVE_BACK, NOT_NOW, OPEN } from './actionWords';
import { shortId, type QuerySeed } from './activityRow';
import { NeedsYouBadge } from './AgentsModeSwitch';
import { groupNeedsYou, requestLabel, type ConnectionRequestGroup, type ConnectionRequestItem, type NeedsYouItem, type NeedsYouListItem, type ProposalItem, type QueryRequestItem } from './needsYou';
import { declineQueryRequest, openQueryRequest } from './queryRequestActions';
import { ProposalCard } from './ProposalCard';
import { useProposalActions } from './useProposalActions';

const T = themeVars;
const MONO = 'var(--atelier-font-mono, "JetBrains Mono", monospace)';

export const NEEDS_YOU_EMPTY = 'Nothing needs you. Agents never change your data; when one needs something, it shows here.';

export interface NeedsYouHandlers {
  /** The user's ordinary connect action. */
  onOpenConnection: (connectionId: string) => void;
  /** Dismisses these requests together; resolves once every one has settled, and says if any failed. */
  onNotNow: (items: ConnectionRequestItem[]) => Promise<void>;
  /** Review: open the Proposal with its reasons and check. */
  onReview: (item: ProposalItem) => void;
  /** True when Review opens the Proposal under its row rather than on another page: only then is it a disclosure. */
  reviewsInPlace: (item: ProposalItem) => boolean;
  /** Fills a tab with a Query request's query, never run (X30 §20): Open as query's own path. */
  onOpenQuery: (seed: QuerySeed) => void;
}

/** The sentence of a Connection request (X30 §8). Every name in it came from elsewhere: text only. */
export function RequestSentence({ item }: { item: ConnectionRequestItem }) {
  return (
    <>
      <b>{item.agent}</b> asked for <b>{item.connectionName}</b>. It is shared, but not open, so the call{' '}
      {item.outcome === 'waiting' ? (
        <>is waiting for you; then accept in {item.client ?? 'the client'} to continue.</>
      ) : (
        <>was refused.</>
      )}
    </>
  );
}

/** The sentence of a Proposal (X30 §8). Agent-supplied names: text only. */
export function ProposalSentence({ item }: { item: ProposalItem }) {
  return (
    <>
      <b>{item.agent}</b>
      {item.rest} a Reference Rule <code style={{ fontFamily: MONO, overflowWrap: 'anywhere' }}>{item.pair}</code>
    </>
  );
}

/** The sentence of a Query request (X30 §20.2). The names came from the Agent: text only. */
export function QueryRequestSentence({ item }: { item: QueryRequestItem }) {
  return (
    <>
      <b>{item.agent}</b> wants to show you {item.what} on{' '}
      <code style={{ fontFamily: MONO, overflowWrap: 'anywhere' }}>{item.namespace}</code>
    </>
  );
}

/**
 * The Agent's reason under a Query request, as a Proposal's is shown: plain
 * text in a quoted style, its line breaks kept, never Markdown, HTML or a link.
 */
export function QueryRequestReason({ item }: { item: QueryRequestItem }) {
  if (item.request.reason === null) return null;
  return (
    <figure
      data-testid="query-request-reason"
      style={{
        margin: '6px 0 0',
        fontSize: T.fsSm,
        color: T.textMuted,
        border: `1px dashed ${T.borderMed}`,
        background: T.surface,
        borderRadius: T.rs,
        padding: '6px 8px',
      }}
    >
      <figcaption style={{ fontSize: T.fsXs, color: T.textGhost, marginBottom: 2 }}>In {item.agent}&apos;s words</figcaption>
      <blockquote style={{ margin: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontStyle: 'italic' }}>{item.request.reason}</blockquote>
    </figure>
  );
}

function IconTile({ kind }: { kind: NeedsYouItem['kind'] | NeedsYouListItem['kind'] }) {
  // A Proposal and a Query request are suggestions, in the accent; a Connection request is a refusal, in the warning colour.
  const request = kind === 'connection-request' || kind === 'connection-group';
  return (
    <span
      aria-hidden
      style={{
        width: 28,
        height: 28,
        borderRadius: T.rs,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: request ? T.warnSoft : T.accentSoft,
        color: request ? T.warn : T.accentInk,
      }}
    >
      {request ? (
        <IconPlugConnectedX size={14} stroke={1.5} />
      ) : kind === 'query-request' ? (
        <IconCode size={14} stroke={1.5} />
      ) : (
        <IconLink size={14} stroke={1.5} />
      )}
    </span>
  );
}

function Row({
  kind,
  meta,
  first,
  sentence,
  actions,
}: {
  kind: NeedsYouItem['kind'] | NeedsYouListItem['kind'];
  /** The line under the sentence; none for a group, whose requests carry their own. */
  meta: string | null;
  first: boolean;
  sentence: React.ReactNode;
  actions: React.ReactNode;
}) {
  return (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: '28px minmax(0,1fr) auto',
        gap: themeVars.gapMd,
        alignItems: 'center',
        padding: '12px 16px',
        borderTop: first ? undefined : `1px solid ${T.border}`,
      }}
    >
      <IconTile kind={kind} />
      <div style={{ minWidth: 0 }}>
        <div style={{ fontSize: T.fsMd, overflowWrap: 'anywhere' }}>{sentence}</div>
        {meta !== null && <div style={{ fontSize: T.fsSm, color: T.textGhost, marginTop: 2, overflowWrap: 'anywhere' }}>{meta}</div>}
      </div>
      <div style={{ display: 'flex', gap: themeVars.gapXs, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end' }}>{actions}</div>
    </div>
  );
}

function RequestRow({ item, handlers, first }: { item: ConnectionRequestItem; handlers: NeedsYouHandlers; first: boolean }) {
  // The button waits for the dismissal, so a second click cannot send it again.
  const [dismissing, setDismissing] = React.useState(false);
  return (
    <li data-testid="needs-you-request">
      <Row
        kind={item.kind}
        meta={item.meta}
        first={first}
        sentence={<RequestSentence item={item} />}
        actions={
          <>
            <Button size="compact-sm" onClick={() => handlers.onOpenConnection(item.connectionId)}>
              Open {item.connectionName}
            </Button>
            <Button
              size="compact-sm"
              variant="subtle"
              color="gray"
              disabled={dismissing}
              aria-label={`${NOT_NOW}: ${requestLabel(item)}`}
              onClick={() => {
                setDismissing(true);
                void handlers.onNotNow([item]).finally(() => setDismissing(false));
              }}
            >
              {NOT_NOW}
            </Button>
          </>
        }
      />
    </li>
  );
}

/**
 * Sessions that asked for one Connection (X30 §19.7): one sentence, the
 * sessions under it each with their own Not now, and Open and Not now for
 * all once. Every name in it came from elsewhere: text only.
 */
function RequestGroupRow({ group, handlers, first }: { group: ConnectionRequestGroup; handlers: NeedsYouHandlers; first: boolean }) {
  // The dismissals run together: the buttons wait for all of them, so a second click cannot send them again.
  const [dismissing, setDismissing] = React.useState(false);
  const dismiss = (requests: ConnectionRequestItem[]) => {
    setDismissing(true);
    void handlers.onNotNow(requests).finally(() => setDismissing(false));
  };
  return (
    <li data-testid="needs-you-request-group" data-connection-id={group.connectionId}>
      <Row
        kind={group.kind}
        meta={null}
        first={first}
        sentence={
          <>
            {group.requests.length} sessions asked for <b>{group.connectionName}</b>
          </>
        }
        actions={
          <>
            <Button size="compact-sm" onClick={() => handlers.onOpenConnection(group.connectionId)}>
              Open {group.connectionName}
            </Button>
            <Button
              size="compact-sm"
              variant="subtle"
              color="gray"
              disabled={dismissing}
              aria-label={`${NOT_NOW} for all: ${group.connectionName}`}
              onClick={() => dismiss(group.requests)}
            >
              {NOT_NOW} for all
            </Button>
          </>
        }
      />
      <ul style={{ listStyle: 'none', margin: 0, padding: '0 16px 10px 56px', display: 'flex', flexDirection: 'column', gap: themeVars.gapXs }}>
        {group.requests.map((request) => (
          <li
            key={request.key}
            data-testid="needs-you-group-session"
            style={{ display: 'flex', alignItems: 'center', gap: themeVars.gapSm, fontSize: T.fsSm, color: T.textGhost }}
          >
            <span style={{ minWidth: 0, flex: 1, overflowWrap: 'anywhere' }}>
              <b style={{ color: T.text, fontWeight: 600 }}>{request.agent}</b>
              {request.meta === '' ? '' : ` · ${request.meta}`}
              {/* Two sessions of one Agent can look alike; the id tells them apart. */}
              <span data-testid="needs-you-group-session-id" style={{ fontFamily: MONO, marginLeft: 6 }}>
                {shortId(request.sessionId)}
              </span>
            </span>
            <Button
              size="compact-xs"
              variant="subtle"
              color="gray"
              disabled={dismissing}
              aria-label={`${NOT_NOW}: ${requestLabel(request)}`}
              onClick={() => dismiss([request])}
            >
              {NOT_NOW}
            </Button>
          </li>
        ))}
      </ul>
    </li>
  );
}

function ProposalRow({
  item,
  handlers,
  first,
  open,
}: {
  item: ProposalItem;
  handlers: NeedsYouHandlers;
  first: boolean;
  /** Reviewed here: the Proposal's card opens under its row. */
  open: boolean;
}) {
  const actions = useProposalActions(item.proposal);
  return (
    <li data-testid={item.status === 'later' ? 'needs-you-later-proposal' : 'needs-you-proposal'} data-proposal-id={item.proposal.id}>
      <Row
        kind={item.kind}
        meta={item.meta}
        first={first}
        sentence={<ProposalSentence item={item} />}
        actions={
          <>
            <Button size="compact-sm" aria-expanded={handlers.reviewsInPlace(item) ? open : undefined} onClick={() => handlers.onReview(item)}>
              Review
            </Button>
            {item.status === 'later' ? (
              <Button size="compact-sm" variant="subtle" color="gray" disabled={actions.busy} aria-label={`${MOVE_BACK}: ${item.agent} ${item.pair}`} onClick={() => void actions.reopen()}>
                {MOVE_BACK}
              </Button>
            ) : (
              <Button size="compact-sm" variant="subtle" color="gray" disabled={actions.busy} aria-label={`${DECLINE}: ${item.agent} ${item.pair}`} onClick={() => void actions.decline()}>
                {DECLINE}
              </Button>
            )}
          </>
        }
      />
      {open && (
        <div style={{ padding: '0 16px 12px 56px' }}>
          <ProposalCard proposal={item.proposal} actions={actions} />
        </div>
      )}
    </li>
  );
}

/** A Query request (X30 §20.2): Open fills an unrun tab, Decline refuses it. No Not now: the request already waits here. */
function QueryRow({ item, handlers, first }: { item: QueryRequestItem; handlers: NeedsYouHandlers; first: boolean }) {
  // Each button waits for main's answer, so a second click cannot send it again.
  const [busy, setBusy] = React.useState(false);
  const act = (run: () => Promise<void>) => {
    setBusy(true);
    void run().finally(() => setBusy(false));
  };
  const label = `${item.agent} ${item.what} on ${item.namespace}`;
  return (
    <li data-testid="needs-you-query" data-request-id={item.request.id}>
      <Row
        kind={item.kind}
        meta={item.meta}
        first={first}
        sentence={
          <>
            <QueryRequestSentence item={item} />
            <QueryRequestReason item={item} />
          </>
        }
        actions={
          <>
            <Button size="compact-sm" disabled={busy} aria-label={`${OPEN}: ${label}`} onClick={() => act(() => openQueryRequest(item, handlers.onOpenQuery))}>
              {OPEN}
            </Button>
            <Button size="compact-sm" variant="subtle" color="gray" disabled={busy} aria-label={`${DECLINE}: ${label}`} onClick={() => act(() => declineQueryRequest(item))}>
              {DECLINE}
            </Button>
          </>
        }
      />
    </li>
  );
}

function ItemRow({ item, handlers, first, reviewing }: { item: NeedsYouListItem; handlers: NeedsYouHandlers; first: boolean; reviewing: string | null }) {
  if (item.kind === 'query-request') return <QueryRow item={item} handlers={handlers} first={first} />;
  if (item.kind === 'connection-group') {
    // One session asked: the row reads as a single request, as before grouping.
    const [only] = item.requests;
    return item.requests.length === 1 && only ? (
      <RequestRow item={only} handlers={handlers} first={first} />
    ) : (
      <RequestGroupRow group={item} handlers={handlers} first={first} />
    );
  }
  return (
    <ProposalRow item={item} handlers={handlers} first={first} open={reviewing === item.proposal.id} />
  );
}

/**
 * Needs you (X30 §8): one list model for Home, a session page and the toasts.
 * Connection requests, one entry per Connection (X30 §19.7), and pending
 * Proposals newest first; set-aside Proposals under a collapsed Not now, counted
 * apart from the badge. `items` are single requests: the list groups them.
 */
export function NeedsYouList({
  items,
  later,
  handlers,
  reviewing = null,
  heading = 'Needs you',
}: {
  items: readonly NeedsYouItem[];
  later: readonly ProposalItem[];
  handlers: NeedsYouHandlers;
  /** The Proposal opened for review in this list, by id. */
  reviewing?: string | null;
  heading?: string;
}) {
  const headingId = React.useId();
  const entries = groupNeedsYou(items);
  const [laterOpen, setLaterOpen] = React.useState(false);
  // A Proposal opened for review from elsewhere opens its group.
  const reviewingLater = reviewing !== null && later.some((l) => l.proposal.id === reviewing);
  const showLater = laterOpen || reviewingLater;
  return (
    <section
      aria-labelledby={headingId}
      data-testid="needs-you"
      style={{ background: T.surface, border: `1px solid ${T.border}`, borderRadius: T.r, minWidth: 0 }}
    >
      <div style={{ display: 'flex', alignItems: 'center', padding: '12px 16px 4px' }}>
        <h2 id={headingId} style={{ margin: 0, fontSize: T.fsMd, fontWeight: 600, display: 'flex', alignItems: 'center', gap: themeVars.gapSm }}>
          {heading} <NeedsYouBadge count={entries.length} />
        </h2>
      </div>
      {entries.length === 0 ? (
        <p style={{ margin: 0, padding: '8px 16px 14px', fontSize: T.fsSm, color: T.textMuted }}>{NEEDS_YOU_EMPTY}</p>
      ) : (
        <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
          {entries.map((item, i) => (
            <ItemRow key={item.key} item={item} handlers={handlers} first={i === 0} reviewing={reviewing} />
          ))}
        </ul>
      )}
      {later.length > 0 && (
        <div style={{ borderTop: `1px solid ${T.border}` }}>
          <UnstyledButton
            aria-expanded={showLater}
            data-testid="needs-you-later-toggle"
            onClick={() => setLaterOpen(!showLater)}
            style={{ display: 'flex', alignItems: 'center', gap: themeVars.gapXs, padding: '8px 16px', fontSize: T.fsSm, color: T.textMuted, width: '100%' }}
          >
            {showLater ? <IconChevronDown size={12} aria-hidden="true" /> : <IconChevronRight size={12} aria-hidden="true" />}
            {NOT_NOW} ({later.length})
          </UnstyledButton>
          {showLater && (
            <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
              {later.map((item, i) => (
                <ItemRow key={item.key} item={item} handlers={handlers} first={i === 0} reviewing={reviewing} />
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
