import React from 'react';
import { Button, CloseButton } from '@mantine/core';
import { IconCode, IconLink, IconNotes, IconPlugConnectedX } from '@tabler/icons-react';
import { themeVars } from '../../theme/themeVars';
import type { AgentAccessState, AgentNoteProposal, AgentProposal } from '@shared/types';
import { DECLINE, NOT_NOW, OPEN, REVIEW } from './actionWords';
import type { QuerySeed } from './activityRow';
import {
  INITIAL_TOASTS,
  foldTitle,
  hideNoteProposalToasts,
  hideProposalToasts,
  hideQueryToasts,
  hideRequestToasts,
  hideToast,
  noteProposalFoldTitle,
  proposalFoldTitle,
  queryFoldTitle,
  stepToasts,
  toastCards,
  type ToastState,
} from './agentToasts';
import { needsYouItems, type ConnectionRequestItem, type NoteProposalItem, type ProposalItem, type QueryRequestItem } from './needsYou';
import { NoteProposalSentence, ProposalSentence, QueryRequestReason, QueryRequestSentence, RequestSentence } from './NeedsYouList';
import { NoteProposalReviewDialog } from './NoteProposalReviewDialog';
import { declineQueryRequest, openQueryRequest } from './queryRequestActions';
import { useNoteProposalActions } from './useNoteProposalActions';
import { useProposalActions } from './useProposalActions';
import { useNow } from './useNow';
import { useTimeZone } from '../../state/timeZone';

const T = themeVars;

/** A Query toast shows this many lines of the Agent's reason; Needs you shows the rest. */
const QUERY_REASON_LINES = 3;

export interface AgentToastHandlers {
  /** The user's ordinary connect action. */
  onOpenConnection: (connectionId: string) => void;
  onViewSession: (item: ConnectionRequestItem) => void;
  /** Switches to Agents mode on the Proposal. */
  onReview: (item: ProposalItem) => void;
  onOpenAgents: () => void;
  /** Fills a tab with a Query request's query, never run (X30 §20). */
  onOpenQuery: (seed: QuerySeed) => void | Promise<boolean | void>;
}

function Card({
  tone,
  icon,
  title,
  sub,
  onDismiss,
  dismissLabel,
  children,
  testId,
}: {
  tone: 'warn' | 'accent';
  icon: React.ReactNode;
  title: React.ReactNode;
  sub: React.ReactNode;
  onDismiss: () => void;
  /** Names what the ✕ closes, so a screen reader hears which toast it is. */
  dismissLabel: string;
  children: React.ReactNode;
  testId: string;
}) {
  return (
    <div
      data-testid={testId}
      style={{
        pointerEvents: 'auto',
        display: 'flex',
        flexDirection: 'column',
        gap: themeVars.gapSm,
        padding: '12px 14px',
        background: T.surface,
        border: `1px solid ${tone === 'warn' ? T.warnBorder : T.border}`,
        borderRadius: T.r,
        boxShadow: T.shadowLg,
      }}
    >
      <div style={{ display: 'grid', gridTemplateColumns: '24px minmax(0,1fr) 20px', gap: themeVars.gapSm, alignItems: 'start' }}>
        <span
          aria-hidden
          style={{
            width: 24,
            height: 24,
            borderRadius: T.rs,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: tone === 'warn' ? T.warnSoft : T.accentSoft,
            color: tone === 'warn' ? T.warn : T.accentInk,
          }}
        >
          {icon}
        </span>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: T.fsMd, overflowWrap: 'anywhere' }}>{title}</div>
          <div style={{ fontSize: T.fsSm, color: T.textMuted, marginTop: 2, overflowWrap: 'anywhere' }}>{sub}</div>
        </div>
        <CloseButton size="sm" aria-label={dismissLabel} onClick={onDismiss} />
      </div>
      <div style={{ display: 'flex', gap: themeVars.gapXs, paddingLeft: 32, flexWrap: 'wrap' }}>{children}</div>
    </div>
  );
}

function ProposalToast({ item, hide, onReview }: { item: ProposalItem; hide: () => void; onReview: (item: ProposalItem) => void }) {
  const actions = useProposalActions(item.proposal);
  return (
    <Card tone="accent" icon={<IconLink size={13} />} title={<ProposalSentence item={item} />} sub={item.meta}
      onDismiss={hide}
      dismissLabel={`Dismiss Proposal from ${item.agent}`}
      testId="agent-toast-proposal"
    >
      <Button
        size="compact-sm"
        onClick={() => {
          hide();
          onReview(item);
        }}
      >
        {REVIEW}
      </Button>
      {/* Not now: the toast goes at once, like Review and the ✕; the Proposal then waits under Not now in Needs you. A failure says so in an error toast. */}
      <Button
        size="compact-sm"
        variant="subtle"
        color="gray"
        disabled={actions.busy}
        onClick={() => {
          hide();
          void actions.later();
        }}
      >
        {NOT_NOW}
      </Button>
    </Card>
  );
}

function NoteProposalToast({ item, hide, onReview }: { item: NoteProposalItem; hide: () => void; onReview: () => void }) {
  const actions = useNoteProposalActions(item.proposal);
  return (
    <Card
      tone="accent"
      icon={<IconNotes size={13} />}
      title={<NoteProposalSentence item={item} />}
      sub={item.meta}
      onDismiss={hide}
      dismissLabel={`Dismiss Note Proposal from ${item.agent}`}
      testId="agent-toast-note-proposal"
    >
      <Button
        size="compact-sm"
        onClick={() => {
          hide();
          onReview();
        }}
      >
        {REVIEW}
      </Button>
      <Button
        size="compact-sm"
        variant="subtle"
        color="gray"
        disabled={actions.busy}
        onClick={() => {
          hide();
          void actions.later();
        }}
      >
        {NOT_NOW}
      </Button>
    </Card>
  );
}

/**
 * A Query request's toast (X30 §20.3): Open fills an unrun tab, Not now hides
 * the toast only, Decline refuses the query. Each hides the toast at once.
 */
function QueryToast({ item, hide, onOpenQuery }: { item: QueryRequestItem; hide: () => void; onOpenQuery: (seed: QuerySeed) => void | Promise<boolean | void> }) {
  const label = `${item.agent} ${item.what} on ${item.namespace}`;
  return (
    <Card
      tone="accent"
      icon={<IconCode size={13} />}
      title={
        <>
          <QueryRequestSentence item={item} />
          <QueryRequestReason item={item} clampLines={QUERY_REASON_LINES} />
        </>
      }
      sub={item.meta}
      onDismiss={hide}
      dismissLabel={`Dismiss query from ${item.agent}`}
      testId="agent-toast-query"
    >
      <Button
        size="compact-sm"
        aria-label={`${OPEN}: ${label}`}
        onClick={() => {
          hide();
          void openQueryRequest(item, onOpenQuery);
        }}
      >
        {OPEN}
      </Button>
      <Button size="compact-sm" variant="subtle" color="gray" onClick={hide}>
        {NOT_NOW}
      </Button>
      <Button
        size="compact-sm"
        variant="subtle"
        color="gray"
        aria-label={`${DECLINE}: ${label}`}
        onClick={() => {
          hide();
          void declineQueryRequest(item);
        }}
      >
        {DECLINE}
      </Button>
    </Card>
  );
}

/**
 * Agent toasts in Databases mode (X30 §10.1): one per new Needs you item,
 * newest on top, bottom right above the status bar. A request toast stays
 * until it is acted on or dismissed; dismissing hides it only, the badge
 * keeps it. From the fourth toast of a kind they fold into one. Nothing
 * shows in Agents mode. The stack is one polite live region, so a new toast
 * is announced, and no toast takes the focus.
 */
export function AgentToastStack({
  state,
  proposals,
  proposalsLoaded,
  noteProposals = [],
  noteProposalsLoaded,
  needsYouVisible,
  handlers,
}: {
  state: AgentAccessState | null;
  proposals: readonly AgentProposal[];
  proposalsLoaded: boolean;
  /** The open Note Proposals; a new one toasts like a Proposal. */
  noteProposals?: readonly AgentNoteProposal[];
  noteProposalsLoaded?: boolean;
  needsYouVisible: boolean;
  handlers: AgentToastHandlers;
}) {
  const now = useNow();
  const timeZone = useTimeZone();
  // No Unreviewed group here: it is saved already, and never toasts.
  const items = needsYouItems(state, now, timeZone, proposals, state?.sessions ?? [], { noteProposals });
  const [toasts, setToasts] = React.useState<ToastState>(INITIAL_TOASTS);
  const [reviewingNote, setReviewingNote] = React.useState<string | null>(null);
  // The toast that opened a review is gone once it opens: focus goes back to the region it stood in.
  const [region, setRegion] = React.useState<HTMLDivElement | null>(null);
  const reviewedNote = items.find((i): i is NoteProposalItem => i.kind === 'note-proposal' && i.proposal.id === reviewingNote);
  // Stepped while rendering: the step returns the same state when nothing changed, so this settles.
  const next = stepToasts(toasts, { items, needsYouVisible, proposalsLoaded, noteProposalsLoaded });
  if (next !== toasts) setToasts(next);
  const cards = toastCards(next, items, needsYouVisible);
  const hide = (key: string) => setToasts((s) => hideToast(s, key));

  return (
    <div
      ref={setRegion}
      tabIndex={-1}
      role="region"
      aria-label="Agent requests"
      aria-live="polite"
      aria-relevant="additions"
      data-testid="agent-toasts"
      style={{
        position: 'fixed',
        right: 20,
        bottom: 40,
        width: 380,
        maxWidth: 'calc(100vw - 40px)',
        display: 'flex',
        flexDirection: 'column',
        gap: themeVars.gapSm,
        zIndex: 300,
        pointerEvents: 'none',
      }}
    >
      {cards.map((card) => {
        if (card.kind === 'fold') {
          return (
            <Card
              key={card.key}
              tone="warn"
              icon={<IconPlugConnectedX size={13} />}
              title={<b>{foldTitle(card.count)}</b>}
              sub="Agents asked for Connections that are shared but not open."
              onDismiss={() => setToasts((s) => hideRequestToasts(s, items))}
              dismissLabel={`Dismiss ${card.count} Agent requests`}
              testId="agent-toast-fold"
            >
              <Button
                size="compact-sm"
                onClick={() => {
                  setToasts((s) => hideRequestToasts(s, items));
                  handlers.onOpenAgents();
                }}
              >
                Open Agents
              </Button>
            </Card>
          );
        }
        if (card.kind === 'proposal-fold') {
          const title = proposalFoldTitle(card.count, card.agent);
          return (
            <Card
              key={card.key}
              tone="accent"
              icon={<IconLink size={13} />}
              title={<b>{title}</b>}
              sub="Reference Rules waiting for your decision."
              onDismiss={() => setToasts((s) => hideProposalToasts(s, items))}
              dismissLabel={`Dismiss ${title}`}
              testId="agent-toast-proposal-fold"
            >
              <Button
                size="compact-sm"
                onClick={() => {
                  setToasts((s) => hideProposalToasts(s, items));
                  handlers.onOpenAgents();
                }}
              >
                {OPEN}
              </Button>
            </Card>
          );
        }
        if (card.kind === 'note-proposal-fold') {
          const title = noteProposalFoldTitle(card.count, card.agent);
          return (
            <Card
              key={card.key}
              tone="accent"
              icon={<IconNotes size={13} />}
              title={<b>{title}</b>}
              sub="Notes waiting for your decision."
              onDismiss={() => setToasts((s) => hideNoteProposalToasts(s, items, card.tokenId))}
              dismissLabel={`Dismiss ${title}`}
              testId="agent-toast-note-proposal-fold"
            >
              <Button
                size="compact-sm"
                onClick={() => {
                  setToasts((s) => hideNoteProposalToasts(s, items, card.tokenId));
                  handlers.onOpenAgents();
                }}
              >
                {OPEN}
              </Button>
            </Card>
          );
        }
        if (card.kind === 'note-proposal') {
          return <NoteProposalToast key={card.key} item={card.item} hide={() => hide(card.key)} onReview={() => setReviewingNote(card.item.proposal.id)} />;
        }
        if (card.kind === 'query-fold') {
          const title = queryFoldTitle(card.count, card.agent);
          return (
            <Card
              key={card.key}
              tone="accent"
              icon={<IconCode size={13} />}
              title={<b>{title}</b>}
              sub="Queries an Agent wants you to look at. Nothing ran."
              onDismiss={() => setToasts((s) => hideQueryToasts(s, items))}
              dismissLabel={`Dismiss ${title}`}
              testId="agent-toast-query-fold"
            >
              <Button
                size="compact-sm"
                onClick={() => {
                  setToasts((s) => hideQueryToasts(s, items));
                  handlers.onOpenAgents();
                }}
              >
                {OPEN}
              </Button>
            </Card>
          );
        }
        if (card.kind === 'proposal') {
          return <ProposalToast key={card.key} item={card.item} hide={() => hide(card.key)} onReview={handlers.onReview} />;
        }
        if (card.kind === 'query') {
          return <QueryToast key={card.key} item={card.item} hide={() => hide(card.key)} onOpenQuery={handlers.onOpenQuery} />;
        }
        const item = card.item;
        return (
          <Card
            key={card.key}
            tone="warn"
            icon={<IconPlugConnectedX size={13} />}
            title={<RequestSentence item={item} />}
            sub={item.meta}
            onDismiss={() => hide(card.key)}
            dismissLabel={`Dismiss request for ${item.connectionName}`}
            testId="agent-toast-request"
          >
            <Button
              size="compact-sm"
              onClick={() => {
                hide(card.key);
                handlers.onOpenConnection(item.connectionId);
              }}
            >
              Open {item.connectionName}
            </Button>
            <Button
              size="compact-sm"
              variant="subtle"
              color="gray"
              onClick={() => {
                hide(card.key);
                handlers.onViewSession(item);
              }}
            >
              View session
            </Button>
          </Card>
        );
      })}
      {reviewedNote && <NoteProposalReviewDialog proposal={reviewedNote.proposal} onClose={() => setReviewingNote(null)} returnFocusTo={region} />}
    </div>
  );
}
