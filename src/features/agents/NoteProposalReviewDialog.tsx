import React from 'react';
import { Button, Checkbox, Group, Modal, Radio, Stack } from '@mantine/core';
import { useDialogFocusReturn } from '../../hooks/useDialogFocusReturn';
import { themeVars } from '../../theme/themeVars';
import type { AgentNoteProposal, AgentProposalSavedFor } from '@shared/types';
import { initialTicked, notesCount, noteProposalCount, noteProposalTarget, reviewRows, suggestedSavedFor } from './noteProposalView';
import { useNoteProposalActions } from './useNoteProposalActions';

const T = themeVars;
const MONO = 'var(--atelier-font-mono, "JetBrains Mono", monospace)';

function Pane({ label, text, empty }: { label: string; text: string | null; empty: string }) {
  return (
    <div style={{ minWidth: 0 }}>
      <div style={{ fontSize: T.fsXs, color: T.textGhost }}>{label}</div>
      {/* The text came from an Agent or from a Note: always drawn as text. */}
      <div style={{ fontSize: T.fsSm, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', color: text === null ? T.textGhost : T.text }}>{text ?? empty}</div>
    </div>
  );
}

/**
 * Reviews a Note Proposal (X31 §5.5): every line ticked at first, the Note now
 * beside the Note proposed, and where the ticked ones are saved (the Family by
 * default). Only Save ticked writes a Note. The Agent's name, the names and the
 * texts are untrusted: drawn as text only. Clicks and Escape stop here, so a
 * surface under the dialog (an opened activity row) does not also react.
 */
export function NoteProposalReviewDialog(props: { proposal: AgentNoteProposal; onClose: () => void }) {
  // A Proposal that changed under the dialog starts over: ticks and the save target follow the new lines, so a decision is never made on a stale view.
  return <ReviewBody key={props.proposal.updatedAt} {...props} />;
}

function ReviewBody({ proposal, onClose }: { proposal: AgentNoteProposal; onClose: () => void }) {
  const actions = useNoteProposalActions(proposal);
  const rows = reviewRows(proposal);
  const [ticked, setTicked] = React.useState<ReadonlySet<string>>(() => new Set(initialTicked(rows)));
  const [savedFor, setSavedFor] = React.useState<AgentProposalSavedFor>(() => suggestedSavedFor(proposal));
  const close = useDialogFocusReturn(onClose);
  const tickedFields = rows.filter((r) => !r.disabled && ticked.has(r.field)).map((r) => r.field);
  const agent = proposal.tokenName || 'An Agent';
  const target = noteProposalTarget(proposal.dbName, proposal.collection);
  const finish = (done: Promise<boolean>) => void done.then((ok) => ok && close());

  return (
    <Modal
      opened
      onClose={close}
      centered
      size={640}
      data-testid="note-proposal-review"
      title={
        <span style={{ overflowWrap: 'anywhere' }}>
          <b>{agent}</b> proposes {notesCount(noteProposalCount(proposal))} on <code style={{ fontFamily: MONO }}>{target}</code>
        </span>
      }
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === 'Escape') e.stopPropagation();
      }}
    >
      <Stack gap="md">
        <div style={{ fontSize: T.fsSm, color: T.textMuted }}>
          On {proposal.connectionName}. Nothing is saved until you press Save ticked.
        </div>
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: themeVars.gapMd }}>
          {rows.map((row) => (
            <li
              key={row.field}
              data-testid="note-proposal-line"
              data-field={row.field}
              style={{ opacity: row.disabled ? 0.6 : 1, borderTop: `1px solid ${T.border}`, paddingTop: themeVars.gapSm }}
            >
              <Checkbox
                label={row.label}
                checked={!row.disabled && ticked.has(row.field)}
                disabled={row.disabled}
                onChange={(e) => {
                  const on = e.currentTarget.checked;
                  setTicked((prev) => {
                    const next = new Set(prev);
                    if (on) next.add(row.field);
                    else next.delete(row.field);
                    return next;
                  });
                }}
              />
              <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)', gap: themeVars.gapMd, marginTop: themeVars.gapXs }}>
                <Pane label="Now" text={row.now} empty="No note yet" />
                {row.familyNow !== null && <Pane label="Family Note now" text={row.familyNow} empty="" />}
                <Pane label="Proposed" text={row.proposed} empty="The text could not be read" />
              </div>
              {row.obsolete && <div style={{ fontSize: T.fsXs, color: T.textGhost, marginTop: 2 }}>Already the current note</div>}
            </li>
          ))}
        </ul>
        {proposal.familyId !== null && (
          <Radio.Group value={savedFor} onChange={(v) => setSavedFor(v as AgentProposalSavedFor)} label="Save for">
            <Group gap="md" mt="xs">
              <Radio value="family" label="The family" />
              <Radio value="connection" label="This connection only" />
            </Group>
          </Radio.Group>
        )}
        <Group justify="flex-end" gap="xs">
          <Button variant="subtle" color="gray" size="xs" disabled={actions.busy} onClick={() => finish(actions.declineAll())}>
            Decline all
          </Button>
          {proposal.status === 'later' ? (
            <Button variant="default" size="xs" disabled={actions.busy} onClick={() => finish(actions.reopen())}>
              Move back
            </Button>
          ) : (
            <Button variant="default" size="xs" disabled={actions.busy} onClick={() => finish(actions.later())}>
              Not now
            </Button>
          )}
          <Button size="xs" disabled={actions.busy || tickedFields.length === 0} onClick={() => finish(actions.decide(tickedFields, savedFor))}>
            Save ticked
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
