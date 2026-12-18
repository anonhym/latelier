import React from 'react';
import { Button } from '@mantine/core';
import { api } from '../../api/atelier';
import { themeVars } from '../../theme/themeVars';
import type { AgentNoteProposal } from '@shared/types';
import { logFailure } from '../../utils/rendererLog';
import { REVIEW } from './actionWords';
import { NoteProposalReviewDialog } from './NoteProposalReviewDialog';
import { lineStatusText, noteProposalTarget } from './noteProposalView';
import { useOpenNoteProposals } from './noteProposalStore';

const T = themeVars;

const STATUS_WORDS = { pending: 'waiting for you', later: 'set aside', decided: 'decided', expired: 'expired' } as const;

/**
 * The Notes block of a session page (X31 §7): every Note Proposal this session
 * filed, open or decided, with each line's status, and Review while it is open.
 * Read again whenever the open Note Proposals change. Nothing shows for a
 * session that proposed none. Names and paths are the Agent's: text only.
 */
export function SessionNotes({ sessionId }: { sessionId: string }) {
  const open = useOpenNoteProposals().list;
  const [proposals, setProposals] = React.useState<readonly AgentNoteProposal[]>([]);
  const [reviewing, setReviewing] = React.useState<string | null>(null);
  React.useEffect(() => {
    let live = true;
    api.agentNoteProposals.list({ sessionId, status: 'all' }).then(
      (list) => live && setProposals(list),
      (err: unknown) => logFailure('listing a session\u2019s Note Proposals', err),
    );
    return () => {
      live = false;
    };
    // `open` is the trigger: it is a new list whenever any Note Proposal changed.
  }, [sessionId, open]);
  if (proposals.length === 0) return null;
  const reviewed = open.find((p) => p.id === reviewing);
  return (
    <section aria-labelledby="session-notes-heading" data-testid="session-notes" style={{ background: T.surface, border: `1px solid ${T.border}`, borderRadius: T.r, minWidth: 0 }}>
      <h2 id="session-notes-heading" style={{ margin: 0, padding: '12px 16px 4px', fontSize: T.fsMd, fontWeight: 600 }}>
        Notes
      </h2>
      <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {proposals.map((p) => {
          const isOpen = p.status === 'pending' || p.status === 'later';
          return (
            <li key={p.id} data-testid="session-note-proposal" data-proposal-id={p.id} style={{ padding: '8px 16px', borderTop: `1px solid ${T.border}` }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: T.gapSm, flexWrap: 'wrap' }}>
                <span style={{ fontSize: T.fsMd, overflowWrap: 'anywhere' }}>
                  <code>{noteProposalTarget(p.dbName, p.collection)}</code> · {STATUS_WORDS[p.status]}
                </span>
                {isOpen && (
                  <Button size="compact-xs" aria-label={`${REVIEW}: ${noteProposalTarget(p.dbName, p.collection)}`} onClick={() => setReviewing(p.id)}>
                    {REVIEW}
                  </Button>
                )}
              </div>
              <ul style={{ listStyle: 'none', margin: '2px 0 0', padding: 0, fontSize: T.fsSm, color: T.textMuted }}>
                {p.lines.map((l) => (
                  <li key={l.id} style={{ overflowWrap: 'anywhere' }}>
                    {lineStatusText(l, p.collection)}
                  </li>
                ))}
              </ul>
            </li>
          );
        })}
      </ul>
      {reviewed && <NoteProposalReviewDialog proposal={reviewed} onClose={() => setReviewing(null)} />}
    </section>
  );
}
