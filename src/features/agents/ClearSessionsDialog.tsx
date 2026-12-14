import React from 'react';
import { Button, Group, Modal, Radio, Stack, Text } from '@mantine/core';
import { api, getErrorMessage } from '../../api/atelier';
import { notify } from '../../theme/notifications';
import type { AgentClearSessionsInput } from '@shared/types';

type Choice = 'empty' | 'olderThan' | 'ended';

const CHOICES: ReadonlyArray<{ value: Choice; label: string }> = [
  { value: 'empty', label: 'Empty sessions only' },
  { value: 'olderThan', label: 'Ended more than 30 days ago' },
  { value: 'ended', label: 'All ended sessions' },
];

const OLDER_THAN_DAYS = 30;

/** What the choice sends: `days` goes with `olderThan` and nothing else. */
function inputFor(choice: Choice, tokenId: string): AgentClearSessionsInput {
  return choice === 'olderThan' ? { scope: choice, days: OLDER_THAN_DAYS, tokenId } : { scope: choice, tokenId };
}

/**
 * Picks which of an Agent's ended sessions to clear (X30 §19.3). It only
 * chooses: main counts what would go and asks in its own dialog, because the
 * Agent Read Log is the user's record of what Agents read. `onCleared` runs
 * once main deleted something.
 */
export function ClearSessionsDialog({ tokenId, onClose, onCleared }: { tokenId: string; onClose: () => void; onCleared: () => void }) {
  const [choice, setChoice] = React.useState<Choice>('empty');
  const [busy, setBusy] = React.useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      const result = await api.agentAccess.clearSessions(inputFor(choice, tokenId));
      if ('cancelled' in result) {
        onClose();
        return;
      }
      notify.success(`Deleted ${result.sessions} ${result.sessions === 1 ? 'session' : 'sessions'}`);
      onCleared();
      onClose();
    } catch (err) {
      notify.error(getErrorMessage(err, 'Could not clear the sessions.'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal opened onClose={onClose} title="Clear ended sessions" centered size={420}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <Stack gap="sm">
          <Radio.Group value={choice} onChange={(v) => setChoice(v as Choice)} label="Which ended sessions">
            <Stack gap="xs" mt="xs">
              {CHOICES.map((c) => (
                <Radio key={c.value} value={c.value} label={c.label} />
              ))}
            </Stack>
          </Radio.Group>
          <Text size="xs" c="dimmed">
            L'Atelier counts what would go and asks you before it deletes anything. Live sessions stay.
          </Text>
          <Group justify="flex-end" gap="xs">
            <Button variant="default" size="xs" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" size="xs" loading={busy}>
              Continue…
            </Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}
