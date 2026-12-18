import React from 'react';
import { Group, Button, Modal, Stack } from '@mantine/core';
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
  const { notes } = useConnectionNotes(connectionId);
  const family = useConnectionFamily(connectionId);
  const close = useDialogFocusReturn(onClose, returnFocusTo);
  const subject = collection ? `${dbName}.${collection}` : dbName;
  // The first render finds the editor closed; the signal that follows opens it on the Note, as the Structure row menu does.
  const [openSignal, setOpenSignal] = React.useState(0);
  React.useEffect(() => {
    queueMicrotask(() => setOpenSignal(1));
  }, []);

  return (
    <Modal opened onClose={close} title={`Note on ${subject}`} centered size="md" aria-label={`Note on ${subject}`}>
      <Stack gap="sm">
        <NoteEditor
          connectionId={connectionId}
          family={family}
          target={{ dbName, ...(collection ? { collection } : {}) }}
          note={noteFor(notes, dbName, collection ?? '', '', true)}
          subject={subject}
          openSignal={openSignal}
        />
        <Group justify="flex-end">
          <Button variant="default" size="compact-xs" onClick={close}>
            Close
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
