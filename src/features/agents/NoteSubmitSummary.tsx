import React from 'react';
import { Button } from '@mantine/core';
import { themeVars } from '../../theme/themeVars';
import type { AgentNoteSubmitSummary } from '@shared/types';
import { NoteProposalReviewDialog } from './NoteProposalReviewDialog';
import { submitSummaryText } from './noteProposalView';
import { useOpenNoteProposals } from './noteProposalStore';
import { REVIEW } from './actionWords';

/**
 * What one `submit_notes` call did, field by field (X31 §7): "Saved: a, b ·
 * Waiting for you: c · Unchanged: d". Review opens the Proposal while it is
 * still open. The field paths are the Agent's: drawn as text only.
 */
export function NoteSubmitSummary({ summary, collection }: { summary: AgentNoteSubmitSummary; collection: string }) {
  const open = useOpenNoteProposals().list;
  const [reviewing, setReviewing] = React.useState(false);
  const proposal = summary.proposalId === null ? undefined : open.find((p) => p.id === summary.proposalId);
  return (
    <div data-testid="note-submit-summary" style={{ display: 'flex', alignItems: 'center', gap: themeVars.gapSm, flexWrap: 'wrap', fontSize: themeVars.fsSm }}>
      <span style={{ overflowWrap: 'anywhere' }}>{submitSummaryText(summary, collection)}</span>
      {proposal && (
        <Button size="compact-xs" onClick={() => setReviewing(true)}>
          {REVIEW}
        </Button>
      )}
      {reviewing && proposal && <NoteProposalReviewDialog proposal={proposal} onClose={() => setReviewing(false)} />}
    </div>
  );
}
