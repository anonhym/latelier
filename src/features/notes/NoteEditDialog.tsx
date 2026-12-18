import React from 'react';
import { Alert, Group, Button, Loader, Modal, Stack } from '@mantine/core';
import { useConnectionFamily } from '../connections/useConnectionFamily';
import { useDialogFocusReturn } from '../../hooks/useDialogFocusReturn';
import { NoteEditor } from './NoteEditor';
import { noteFor } from './noteLookup';
import { useConnectionNotes } from './notesStore';

export interface NoteEditDialogProps {
  connectionId: string;
  dbName: string;
  /** Absent for a Database Note. */
  collection?: string;
  onClose: () => void;
  /** Supplied when the opener is gone by first render (context menu). */
  returnFocusTo?: HTMLElement | null;
}

/**
 * "Edit note…" from the navigator: one Note in a modal. The Database Note is
 * edited nowhere else, since Structure shows Collections and their fields.
 */
export function NoteEditDialog({ connectionId, dbName, collection, onClose, returnFocusTo }: NoteEditDialogProps) {
  const { notes, loaded, error, reload } = useConnectionNotes(connectionId);
  const family = useConnectionFamily(connectionId);
  const close = useDialogFocusReturn(onClose, returnFocusTo);
  const subject = collection ? `${dbName}.${collection}` : dbName;
  // The editor opens once the Notes have been read: opened sooner it would take the existing Note for a new one and stay blank.
  // The first render finds it closed; the signal that follows opens it on the Note, as the Structure row menu does.
  const ready = loaded && error === null;
  const [openSignal, setOpenSignal] = React.useState(0);
  React.useEffect(() => {
    if (ready) queueMicrotask(() => setOpenSignal(1));
  }, [ready]);

  return (
    <Modal opened onClose={close} title={`Note on ${subject}`} centered size="md" aria-label={`Note on ${subject}`}>
      <Stack gap="sm">
        {ready ? (
          <NoteEditor
            connectionId={connectionId}
            family={family}
            target={{ dbName, ...(collection ? { collection } : {}) }}
            note={noteFor(notes, dbName, collection ?? '', '', true)}
            subject={subject}
            openSignal={openSignal}
          />
        ) : error !== null ? (
          <Alert color="red" variant="light" role="alert" p="xs">
            {error}{' '}
            <Button variant="subtle" size="compact-xs" onClick={() => void reload()}>
              Try again
            </Button>
          </Alert>
        ) : (
          <Group gap="xs" role="status" aria-label="Loading note">
            <Loader size="xs" />
          </Group>
        )}
        <Group justify="flex-end">
          <Button variant="default" size="compact-xs" onClick={close}>
            Close
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
