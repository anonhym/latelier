import React from 'react';
import { Alert, Button, Group, Modal, Stack, Text, Textarea } from '@mantine/core';
import { NOTE_MAX_CHARS } from '@shared/defaults';
import type { EffectiveNote, NoteValueKind, SettingOwner } from '@shared/types';
import { api, getErrorMessage, isIpcError } from '../../api/atelier';
import { useDialogFocusReturn } from '../../hooks/useDialogFocusReturn';
import { themeVars } from '../../theme/themeVars';
import {
  ADD_A_NOTE,
  AGENTS_READ_SENTENCE,
  HIDDEN_HERE,
  NOTE_CHANGED,
  THIS_CONNECTION_ONLY,
  confirmDeleteSharedTitle,
  valueWarning,
} from './noteCopy';
import { detectedKinds } from './noteErrors';
import { noteOriginBadge } from './noteLookup';
import { refreshNotes } from './notesStore';

/** What an edit writes: a first Note, or a change to one that already exists. */
type EditKind =
  | 'new' // no Note yet: the Family's, unless "This connection only" is ticked
  | 'local' // the Connection's own Note
  | 'shared' // "Change for the whole family"
  | 'override' // this Connection's version of a shared Note
  | 'newOverride'; // "Override on this connection", seeded with the shared text

export interface NoteEditorProps {
  connectionId: string;
  /** The Family the Connection belongs to, or null. A new Note is the Family's by default. */
  family: { id: string; name: string } | null;
  target: { dbName: string; collection?: string; field?: string };
  /** The effective Note for the target, hidden Override included; undefined when there is none. */
  note: EffectiveNote | undefined;
  /** The target in words, so each control has its own name ("orders.amount"). */
  subject: string;
  /** What the add control says when there is no Note. */
  addLabel?: string;
  compact?: boolean;
  /** A changed value (above 0) asks the editor to open, or to take focus when the Note offers a choice. */
  openSignal?: number;
}

function codePoints(text: string): number {
  return Array.from(text.trim()).length;
}

/**
 * One Note, read and edited in place (X31 §7). The text is always rendered as
 * text: React never reads it as markup, and nothing here turns a URL into a link.
 * Saving writes the Note and nothing else: no sample runs, no tab state changes.
 */
export function NoteEditor({
  connectionId,
  family,
  target,
  note,
  subject,
  addLabel = ADD_A_NOTE,
  compact = false,
  openSignal = 0,
}: NoteEditorProps) {
  const T = themeVars;
  const [edit, setEdit] = React.useState<EditKind | null>(null);
  const [draft, setDraft] = React.useState('');
  const [connectionOnly, setConnectionOnly] = React.useState(false);
  const [warning, setWarning] = React.useState<NoteValueKind[] | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [confirmDelete, setConfirmDelete] = React.useState(false);
  // An action that swaps this editor's buttons (Delete, Reset to shared, Hide here) unmounts the one that was focused; focus moves to the first control left, never to the page.
  const [refocus, setRefocus] = React.useState(false);
  // An Escape, a Cancel or a save already decided this edit; the blur that follows the textarea going away must not save it again.
  const settled = React.useRef(false);
  const root = React.useRef<HTMLDivElement>(null);
  const area = React.useRef<HTMLTextAreaElement>(null);

  // A fresh edit is not yet decided. Done in an effect so the start itself touches no ref.
  React.useEffect(() => {
    if (edit !== null) settled.current = false;
  }, [edit]);

  React.useEffect(() => {
    if (!refocus) return;
    root.current?.querySelector<HTMLElement>('button')?.focus();
    queueMicrotask(() => setRefocus(false));
  }, [refocus]);

  const startEdit = React.useCallback((kind: EditKind, seed: string) => {
    setDraft(seed);
    setConnectionOnly(false);
    setWarning(null);
    setError(null);
    setEdit(kind);
  }, []);

  const stopEdit = () => {
    settled.current = true;
    setEdit(null);
    setWarning(null);
    setError(null);
  };

  const kindOf = React.useCallback((n: EffectiveNote | undefined): EditKind => {
    if (!n) return 'new';
    return n.origin === 'override' ? 'override' : n.origin === 'shared' ? 'shared' : 'local';
  }, []);

  // A context-menu "Edit note" lands here. A Note that offers a choice (shared, hidden) takes focus on its first control instead of guessing which one the user meant.
  const lastSignal = React.useRef(openSignal);
  React.useEffect(() => {
    if (openSignal === lastSignal.current) return;
    lastSignal.current = openSignal;
    if (edit !== null) return;
    if (!note || (note.origin !== 'shared' && !note.hidden)) {
      // Deferred: a state change in the effect body would render twice before the parent settles.
      queueMicrotask(() => startEdit(kindOf(note), note?.text ?? ''));
      return;
    }
    root.current?.querySelector<HTMLElement>('button')?.focus();
  }, [openSignal, note, edit, startEdit, kindOf]);

  const write = async (kind: EditKind, text: string, allowDetected: boolean): Promise<void> => {
    const flag = allowDetected ? { allowDetected: true } : {};
    const targetFields = {
      dbName: target.dbName,
      ...(target.collection ? { collection: target.collection } : {}),
      ...(target.field ? { field: target.field } : {}),
    };
    if (kind === 'override' || kind === 'newOverride') {
      const sharedNoteId = kind === 'newOverride' ? note?.id : note?.sharedNoteId;
      if (!sharedNoteId) throw new Error(`an override of ${subject} has no shared note to replace`);
      await api.notes.override({ connectionId, sharedNoteId, patch: { text, ...flag } });
      return;
    }
    let owner: SettingOwner;
    if (kind === 'new') owner = family && !connectionOnly ? { familyId: family.id } : { connectionId };
    else if (kind === 'shared' && note) owner = note.owner;
    else owner = { connectionId };
    await api.notes.set({ owner, ...targetFields, text, ...flag });
  };

  const save = async (allowDetected: boolean, onBlur = false): Promise<void> => {
    if (edit === null || busy) return;
    const length = codePoints(draft);
    // Leaving the field with nothing in it gives the old text back; only an explicit Save says why it cannot be saved.
    if (length === 0 && (edit === 'new' || onBlur)) {
      stopEdit();
      return;
    }
    if (length === 0 || length > NOTE_MAX_CHARS) {
      setError(`A note takes 1 to ${NOTE_MAX_CHARS} characters. To remove it, cancel and use Delete.`);
      return;
    }
    // Overriding is the user's act even with the text unchanged: it takes the Note off the Family's updates.
    if (edit !== 'new' && edit !== 'newOverride' && note && draft.trim() === note.text) {
      stopEdit();
      return;
    }
    settled.current = true;
    setBusy(true);
    setError(null);
    try {
      await write(edit, draft, allowDetected);
      await refreshNotes(connectionId);
      setEdit(null);
      setWarning(null);
    } catch (err) {
      settled.current = false;
      const kinds = detectedKinds(err);
      if (kinds) setWarning(kinds);
      else setError(getErrorMessage(err, 'The note could not be saved'));
    } finally {
      setBusy(false);
    }
  };

  const run = async (action: () => Promise<unknown>, failure: string): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await action();
      await refreshNotes(connectionId);
      setRefocus(true);
    } catch (err) {
      setError(getErrorMessage(err, failure));
    } finally {
      setBusy(false);
    }
  };

  const hide = (n: EffectiveNote) =>
    run(async () => {
      if (!n.sharedNoteId) throw new Error(`an override of ${subject} has no shared note to hide`);
      await api.notes.override({ connectionId, sharedNoteId: n.sharedNoteId, patch: { hidden: true } });
    }, 'The note could not be hidden');

  // Keep: the Agent stays the author, the mark goes.
  // The request names the version the user saw: when the Agent replaced the text meanwhile, nothing is
  // marked, the list is read again and the user is told to look at the new text.
  const keep = (n: EffectiveNote) =>
    run(async () => {
      try {
        await api.notes.review({ id: n.id, updatedAt: n.updatedAt });
      } catch (err) {
        if (!isIpcError(err) || err.code !== 'CONFLICT') throw err;
        await refreshNotes(connectionId);
        throw new Error(NOTE_CHANGED, { cause: err });
      }
    }, 'The note could not be kept');
  const remove = (n: EffectiveNote) => run(() => api.notes.delete({ id: n.id }), 'The note could not be deleted');
  const reset = (n: EffectiveNote) =>
    run(() => api.notes.resetToShared({ id: n.id }), 'The note could not be reset');

  const name = (label: string) => `${label}: ${subject}`;
  const errorAlert = error ? (
    <Alert color="red" variant="light" role="alert" p="xs">
      {error}
    </Alert>
  ) : null;

  // Escape and Cmd/Ctrl+Enter act on the whole editor, wherever focus is inside it. A native listener on the root keeps the
  // handler off a non-interactive element, and its stopPropagation still reaches the surfaces (a tab, a drawer) that answer Escape.
  const keyHandler = React.useRef<(e: KeyboardEvent) => void>(() => {});
  React.useEffect(() => {
    keyHandler.current = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        stopEdit();
      } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        e.stopPropagation();
        void save(false);
      }
    };
  });
  const editing = edit !== null;
  React.useEffect(() => {
    const el = root.current;
    if (!editing || !el) return;
    const onKey = (e: KeyboardEvent) => keyHandler.current(e);
    el.addEventListener('keydown', onKey);
    return () => el.removeEventListener('keydown', onKey);
  }, [editing]);

  if (edit !== null) {
    const length = codePoints(draft);
    const over = length > NOTE_MAX_CHARS;
    return (
      <div
        ref={root}
        data-note-editor={subject}
      >
        <Stack gap={T.gapXs}>
          <Textarea
            ref={area}
            aria-label={`Note on ${subject}`}
            value={draft}
            autoFocus
            autosize
            minRows={compact ? 2 : 3}
            maxRows={10}
            disabled={busy}
            onChange={(e) => {
              setDraft(e.currentTarget.value);
              // The warning described the text it was raised for.
              setWarning(null);
              setError(null);
            }}
            onFocus={(e) => {
              const end = e.currentTarget.value.length;
              e.currentTarget.setSelectionRange(end, end);
            }}
            onBlur={(e) => {
              if (settled.current || busy || warning) return;
              // Focus moving to this editor's own Save, Cancel or checkbox is not leaving it.
              if (e.relatedTarget instanceof Node && root.current?.contains(e.relatedTarget)) return;
              void save(false, true);
            }}
          />
          <Group gap="xs" justify="space-between" wrap="nowrap">
            <Text size="xs" c={over ? 'red' : 'dimmed'} data-testid="note-counter">
              {length}/{NOTE_MAX_CHARS}
            </Text>
            <Text size="xs" c="dimmed">
              {AGENTS_READ_SENTENCE}
            </Text>
          </Group>
          {warning && (
            <Alert color="yellow" variant="light" role="alert" p="xs">
              <Stack gap={T.gapXs}>
                <span>{valueWarning(warning)}</span>
                <Group gap="xs">
                  <Button size="compact-xs" disabled={busy} onClick={() => void save(true)}>
                    Save anyway
                  </Button>
                  <Button
                    size="compact-xs"
                    variant="default"
                    onClick={() => {
                      setWarning(null);
                      area.current?.focus();
                    }}
                  >
                    Edit
                  </Button>
                </Group>
              </Stack>
            </Alert>
          )}
          {errorAlert}
          <Group gap="xs" align="center">
            <Button size="compact-xs" disabled={busy || over || length === 0 || warning !== null} onClick={() => void save(false)}>
              Save
            </Button>
            {edit === 'new' && family && (
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: T.gapXs, fontSize: T.fsSm, color: T.text }}>
                <input
                  type="checkbox"
                  checked={connectionOnly}
                  disabled={busy}
                  onChange={(e) => setConnectionOnly(e.currentTarget.checked)}
                />
                {THIS_CONNECTION_ONLY}
              </label>
            )}
            <Button size="compact-xs" variant="default" disabled={busy} onClick={stopEdit}>
              Cancel
            </Button>
          </Group>
        </Stack>
      </div>
    );
  }

  if (!note) {
    return (
      <div ref={root} data-note-editor={subject}>
        <Button
          size="compact-xs"
          variant="subtle"
          aria-label={name(addLabel)}
          onClick={() => startEdit('new', '')}
        >
          {addLabel}
        </Button>
        {errorAlert}
      </div>
    );
  }

  const badge = noteOriginBadge(note);
  const badgeEl = (
    <span
      title={badge.hint}
      style={{
        fontSize: T.fsXs,
        color: note.origin === 'local' ? T.textMuted : T.accent,
        border: `1px solid ${T.border}`,
        borderRadius: T.rs,
        padding: '0 6px',
        whiteSpace: 'nowrap',
      }}
    >
      {badge.label}
    </span>
  );

  const button = (label: string, onClick: () => void, color?: string) => (
    <Button
      key={label}
      size="compact-xs"
      variant="subtle"
      color={color}
      disabled={busy}
      aria-label={name(label)}
      onClick={onClick}
    >
      {label}
    </Button>
  );

  let actions: React.ReactNode;
  if (note.hidden) {
    actions = button('Reset to shared', () => void reset(note));
  } else if (note.origin === 'shared') {
    actions = (
      <>
        {!note.reviewed && button('Keep', () => void keep(note))}
        {button('Change for the whole family', () => startEdit('shared', note.text))}
        {button('Override on this connection', () => startEdit('newOverride', note.text))}
        {button('Delete', () => setConfirmDelete(true), 'red')}
      </>
    );
  } else if (note.origin === 'override') {
    actions = (
      <>
        {button('Edit', () => startEdit('override', note.text))}
        {button('Reset to shared', () => void reset(note))}
        {button('Hide here', () => void hide(note))}
      </>
    );
  } else {
    actions = (
      <>
        {!note.reviewed && button('Keep', () => void keep(note))}
        {button('Edit', () => startEdit('local', note.text))}
        {button('Delete', () => void remove(note), 'red')}
      </>
    );
  }

  return (
    <div ref={root} data-note-editor={subject}>
      <Stack gap={T.gapXs}>
        {note.hidden ? (
          <Text size="xs" c="dimmed">
            {HIDDEN_HERE}
          </Text>
        ) : (
          <div
            title={note.text}
            style={{
              whiteSpace: 'pre-wrap',
              overflowWrap: 'anywhere',
              fontSize: T.fsSm,
              color: T.text,
              ...(compact
                ? { display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }
                : {}),
            }}
          >
            {note.text}
          </div>
        )}
        <Group gap={T.gapXs} align="center">
          {badgeEl}
          {!note.reviewed && !note.hidden && (
            <span data-testid="note-unreviewed" style={{ fontSize: T.fsXs, color: T.warnText, border: `1px solid ${T.warnBorder}`, borderRadius: T.rs, padding: '0 6px', whiteSpace: 'nowrap' }}>
              Unreviewed · {note.authorName ?? 'an Agent'}
            </span>
          )}
          {actions}
        </Group>
        {errorAlert}
      </Stack>
      {confirmDelete && (
        <ConfirmDeleteShared
          familyName={family?.name ?? 'this family'}
          onCancel={() => setConfirmDelete(false)}
          onConfirm={() => {
            setConfirmDelete(false);
            void remove(note);
          }}
        />
      )}
    </div>
  );
}

function ConfirmDeleteShared({
  familyName,
  onCancel,
  onConfirm,
}: {
  familyName: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const close = useDialogFocusReturn(onCancel);
  const confirm = useDialogFocusReturn(onConfirm);
  return (
    <Modal opened onClose={close} title={confirmDeleteSharedTitle(familyName)} size="sm" centered>
      <Group justify="flex-end" gap="xs">
        <Button size="compact-sm" variant="default" onClick={close}>
          Cancel
        </Button>
        <Button size="compact-sm" color="red" onClick={confirm}>
          Delete
        </Button>
      </Group>
    </Modal>
  );
}
