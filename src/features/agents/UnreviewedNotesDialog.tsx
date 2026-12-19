import React from 'react';
import { Alert, Button, Group, Modal, Stack, Textarea } from '@mantine/core';
import { NOTE_MAX_CHARS } from '@shared/defaults';
import type { ConnectionFamily, ConnectionSummary, Note, NoteValueKind } from '@shared/types';
import { api, getErrorMessage, isIpcError } from '../../api/atelier';
import { useDialogFocusReturn } from '../../hooks/useDialogFocusReturn';
import { themeVars } from '../../theme/themeVars';
import { confirmDestructive } from '../../utils/confirm';
import { logFailure } from '../../utils/rendererLog';
import { confirmDeleteSharedTitle, NOTE_CHANGED, valueWarning } from '../notes/noteCopy';
import { detectedKinds } from '../notes/noteErrors';
import { deleteUnreviewedLabel, notesCount, noteProposalTarget } from './noteProposalView';
import { refreshUnreviewedNotes, unreviewedTotal, useUnreviewedNotes } from './unreviewedNotesStore';
import { useDeleteUnreviewed } from './useDeleteUnreviewed';

const T = themeVars;
const MONO = 'var(--atelier-font-mono, "JetBrains Mono", monospace)';

function ownerName(note: Note, families: readonly ConnectionFamily[], connections: readonly ConnectionSummary[]): string {
  if ('familyId' in note.owner) {
    const id = note.owner.familyId;
    return families.find((f) => f.id === id)?.name ?? 'A family';
  }
  const id = note.owner.connectionId;
  return connections.find((c) => c.id === id)?.name ?? 'A connection';
}

/** `shop.orders.status`, `shop.orders` or `shop`: where a Note sits. */
function notePath(note: Note): string {
  const where = noteProposalTarget(note.dbName, note.collection);
  return note.field === '' ? where : `${where}.${note.field}`;
}

function NoteRow({ note, owner }: { note: Note; owner: string }) {
  const [editing, setEditing] = React.useState(false);
  const [draft, setDraft] = React.useState(note.text);
  const [warning, setWarning] = React.useState<NoteValueKind[] | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  const act = async (work: () => Promise<unknown>, failure: string): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      await work();
      return true;
    } catch (err) {
      setError(isIpcError(err) && err.code === 'CONFLICT' ? NOTE_CHANGED : getErrorMessage(err, failure));
      return false;
    } finally {
      setBusy(false);
      void refreshUnreviewedNotes();
    }
  };

  const save = async (allowDetected: boolean) => {
    const text = draft.trim();
    if (text === '' || Array.from(text).length > NOTE_MAX_CHARS) {
      setError(`A note takes 1 to ${NOTE_MAX_CHARS} characters.`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      // Saving replaces the Note and makes the user its author, reviewed.
      await api.notes.set({
        owner: note.owner,
        dbName: note.dbName,
        ...(note.collection !== '' ? { collection: note.collection } : {}),
        ...(note.field !== '' ? { field: note.field } : {}),
        text,
        ...(allowDetected ? { allowDetected: true } : {}),
      });
      setEditing(false);
      setWarning(null);
    } catch (err) {
      const kinds = detectedKinds(err);
      if (kinds) setWarning(kinds);
      else setError(getErrorMessage(err, 'The note could not be saved'));
    } finally {
      setBusy(false);
      void refreshUnreviewedNotes();
    }
  };

  const remove = async () => {
    if ('familyId' in note.owner) {
      const yes = await confirmDestructive({ title: confirmDeleteSharedTitle(owner), body: 'This cannot be undone.', confirmLabel: 'Delete', focusCancel: true });
      if (!yes) return;
    }
    await act(() => api.notes.delete({ id: note.id }), 'The note could not be deleted');
  };

  return (
    <li data-testid="unreviewed-note" data-note-id={note.id} style={{ borderTop: `1px solid ${T.border}`, paddingTop: themeVars.gapSm }}>
      <div style={{ fontSize: T.fsSm, color: T.textMuted, overflowWrap: 'anywhere' }}>
        {owner} · <code style={{ fontFamily: MONO }}>{notePath(note)}</code>
      </div>
      {editing ? (
        <Stack gap={themeVars.gapXs} mt={themeVars.gapXs}>
          <Textarea
            aria-label={`Note on ${notePath(note)}`}
            value={draft}
            autosize
            minRows={2}
            maxRows={8}
            disabled={busy}
            onChange={(e) => {
              setDraft(e.currentTarget.value);
              setWarning(null);
              setError(null);
            }}
          />
          {warning && (
            <Alert color="yellow" variant="light" role="alert" p="xs">
              <Stack gap={themeVars.gapXs}>
                <span>{valueWarning(warning)}</span>
                <Group gap="xs">
                  <Button size="compact-xs" disabled={busy} onClick={() => void save(true)}>
                    Save anyway
                  </Button>
                  <Button size="compact-xs" variant="default" onClick={() => setWarning(null)}>
                    Edit
                  </Button>
                </Group>
              </Stack>
            </Alert>
          )}
          {error && (
            <Alert color="red" variant="light" role="alert" p="xs">
              {error}
            </Alert>
          )}
          <Group gap="xs">
            <Button size="compact-xs" disabled={busy || warning !== null} onClick={() => void save(false)}>
              Save
            </Button>
            <Button
              size="compact-xs"
              variant="default"
              disabled={busy}
              onClick={() => {
                setEditing(false);
                setDraft(note.text);
                setWarning(null);
                setError(null);
              }}
            >
              Cancel
            </Button>
          </Group>
        </Stack>
      ) : (
        <>
          {/* The Agent's text: always drawn as text. */}
          <div style={{ fontSize: T.fsMd, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', margin: '2px 0 4px' }}>{note.text}</div>
          <Group gap={themeVars.gapXs}>
            <Button
              size="compact-xs"
              variant="default"
              disabled={busy}
              aria-label={`Keep: ${notePath(note)}`}
              onClick={() => void act(() => api.notes.review({ id: note.id, updatedAt: note.updatedAt }), 'The note could not be kept')}
            >
              Keep
            </Button>
            <Button size="compact-xs" variant="subtle" color="gray" disabled={busy} aria-label={`Edit: ${notePath(note)}`} onClick={() => {
                // The Agent may have replaced the text since this row mounted: edit what is shown now.
                setDraft(note.text);
                setEditing(true);
              }}>
              Edit
            </Button>
            <Button size="compact-xs" variant="subtle" color="red" disabled={busy} aria-label={`Delete: ${notePath(note)}`} onClick={() => void remove()}>
              Delete
            </Button>
          </Group>
          {error && (
            <Alert color="red" variant="light" role="alert" p="xs" mt={themeVars.gapXs}>
              {error}
            </Alert>
          )}
        </>
      )}
    </li>
  );
}

/**
 * One Agent's Unreviewed Notes (X31 §6.3): each with Keep (the Agent stays its
 * author, the mark goes), Edit (the user becomes the author) and Delete, and
 * Delete all behind a confirm. The list is the shared store, so a change made
 * anywhere shows here. Names, paths and texts came from an Agent or a
 * Connection: drawn as text only. Clicks and Escape stop here.
 */
export function UnreviewedNotesDialog({ tokenId, agent, onClose }: { tokenId: string; agent: string; onClose: () => void }) {
  const close = useDialogFocusReturn(onClose);
  const unreviewed = useUnreviewedNotes();
  const notes = unreviewed.list.filter((n) => n.authorTokenId === tokenId);
  const unreadable = unreviewed.unreadable.get(tokenId) ?? 0;
  const total = unreviewedTotal(unreviewed, tokenId);
  const [names, setNames] = React.useState<{ families: ConnectionFamily[]; connections: ConnectionSummary[] }>({ families: [], connections: [] });
  const deleteAll = useDeleteUnreviewed(tokenId, agent, total);

  React.useEffect(() => {
    let live = true;
    void Promise.all([api.families.list(), api.conn.list()]).then(
      ([families, connections]) => live && setNames({ families, connections }),
      (err: unknown) => logFailure('naming the owners of Unreviewed Notes', err),
    );
    return () => {
      live = false;
    };
  }, []);

  return (
    <Modal
      opened
      onClose={close}
      centered
      size={620}
      data-testid="unreviewed-notes-dialog"
      title={
        <span style={{ overflowWrap: 'anywhere' }}>
          <b>{agent}</b> saved {notesCount(total)} you have not reviewed
        </span>
      }
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === 'Escape') e.stopPropagation();
      }}
    >
      <Stack gap="md">
        <div style={{ fontSize: T.fsSm, color: T.textMuted }}>
          These are in effect now. Keep removes the mark, Edit makes the note yours, Delete removes it.
        </div>
        {total === 0 ? (
          <div style={{ fontSize: T.fsSm, color: T.textMuted }}>No unreviewed notes.</div>
        ) : (
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: themeVars.gapMd }}>
            {notes.map((n) => (
              <NoteRow key={n.id} note={n} owner={ownerName(n, names.families, names.connections)} />
            ))}
          </ul>
        )}
        {unreadable > 0 && (
          <div data-testid="unreadable-unreviewed" style={{ fontSize: T.fsSm, color: T.textMuted }}>
            {unreadable} {unreadable === 1 ? 'note cannot' : 'notes cannot'} be opened. {unreadable === 1 ? 'It is' : 'They are'} deleted too.
          </div>
        )}
        <Group justify="space-between" gap="xs">
          <Button
            size="xs"
            variant="outline"
            color="red"
            disabled={total === 0 || deleteAll.busy}
            onClick={() => void deleteAll.run()}
          >
            {deleteUnreviewedLabel(total)}
          </Button>
          <Button size="xs" variant="default" onClick={close}>
            Close
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
