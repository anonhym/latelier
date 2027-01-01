import React from 'react';
import { Alert, Button, Code, Group, Modal, Stack, Text } from '@mantine/core';
import type { ConnectionSummary } from '@shared/types';
import { api } from '../../api/atelier';
import { SubmitButton } from '../../components/SubmitButton';
import { useDialogFocusReturn } from '../../hooks/useDialogFocusReturn';
import { notify } from '../../theme/notifications';
import { addSampleData, leftBehindText, writtenText, type SampleDataOutcome } from './addSampleData';
import { buildSampleData, SAMPLE_DB } from './sampleDataset';

interface AddSampleDataDialogProps {
  connection: ConnectionSummary;
  onClose: () => void;
  /** Something was written, whether all of it or part. */
  onWritten: (connectionId: string, collections: string[]) => void;
}

/** `host:port`; an SRV host stands alone, since its records carry the ports. */
function address({ connectionType, host, port }: ConnectionSummary): string {
  return connectionType === 'srv' ? host : `${host}:${port}`;
}

/**
 * Asks before the sample database is created, naming the Connection and the
 * host (W01 §14.7.1): the one place the app offers to write data of its own.
 */
export function AddSampleDataDialog({ connection, onClose, onWritten }: AddSampleDataDialogProps) {
  const close = useDialogFocusReturn(onClose);
  const data = React.useMemo(() => buildSampleData(), []);
  const [running, setRunning] = React.useState(false);
  const [failed, setFailed] = React.useState<Extract<SampleDataOutcome, { ok: false }> | null>(null);
  const leftBehind = failed !== null && (failed.written.length > 0 || failed.unsure !== undefined);
  const total = data.reduce((sum, { docs }) => sum + docs.length, 0);

  const run = async () => {
    if (running) return;
    setRunning(true);
    setFailed(null);
    const outcome = await addSampleData(api, connection.id, data);
    setRunning(false);
    const touched = outcome.written.map((w) => w.name);
    if (!outcome.ok && outcome.unsure && !touched.includes(outcome.unsure)) touched.push(outcome.unsure);
    if (touched.length > 0) onWritten(connection.id, touched);
    if (!outcome.ok) {
      setFailed(outcome);
      return;
    }
    notify.success(`${SAMPLE_DB} added: ${writtenText(outcome.written)}`);
    close();
  };

  return (
    <Modal
      opened
      // The write goes on in main whatever the dialog does, so it stays up until the answer is in.
      onClose={running ? () => {} : close}
      withCloseButton={!running}
      title={`Add sample data to ${connection.name}?`}
      centered
      size="md"
    >
      <Stack gap="md">
        <Text size="sm" c="dimmed" lh={1.5}>
          This creates the database <Code>{SAMPLE_DB}</Code> on <Code>{address(connection)}</Code>, with {data.length}{' '}
          collections and {total} documents. Nothing else on the server changes.
        </Text>
        {failed && (
          <Alert color="red" variant="light" role="alert">
            <div>{failed.message}</div>
            <div>{leftBehindText(failed)}</div>
          </Alert>
        )}
        <Group justify="flex-end" gap="xs">
          <Button variant="default" size="xs" onClick={close} disabled={running}>
            {failed ? 'Close' : 'Cancel'}
          </Button>
          {/* Nothing to try again once the database is there: it has to be dropped first. */}
          {!leftBehind && (
            <SubmitButton variant="filled" size="xs" onClick={() => void run()} submitting={running}>
              {running ? 'Adding…' : 'Add sample data'}
            </SubmitButton>
          )}
        </Group>
      </Stack>
    </Modal>
  );
}
