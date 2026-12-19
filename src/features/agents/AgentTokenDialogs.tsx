import React from 'react';
import { Button, Group, Modal, Stack, Text, TextInput } from '@mantine/core';
import type { AgentTokenInfo } from '@shared/types';
import { AGENT_NAME_MAX } from './connectPanel';
import type { AgentTokenActions } from './useAgentTokenActions';

/** The app dialog of an Agent's menu: a new name. Copying a setup again goes through the Connect panel. */
export function AgentTokenDialogs({ actions }: { actions: AgentTokenActions }) {
  const { dialog } = actions;
  if (!dialog) return null;
  return <RenameDialog token={dialog.token} actions={actions} />;
}

function RenameDialog({ token, actions }: { token: AgentTokenInfo; actions: AgentTokenActions }) {
  const [name, setName] = React.useState(token.name);
  const trimmed = name.trim();
  const valid = trimmed.length >= 1 && trimmed.length <= AGENT_NAME_MAX;
  return (
    <Modal opened onClose={actions.closeDialog} title={`Rename “${token.name}”`} centered size={420}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) void actions.rename(token, trimmed);
        }}
      >
        <Stack gap="sm">
          <TextInput
            size="xs"
            label="Agent name"
            value={name}
            maxLength={AGENT_NAME_MAX}
            data-autofocus
            onChange={(e) => setName(e.currentTarget.value)}
          />
          <Text size="xs" c="dimmed">
            The Agent Read Log keeps the name each row was written with.
          </Text>
          <Group justify="flex-end" gap="xs">
            <Button variant="default" size="xs" onClick={actions.closeDialog}>
              Cancel
            </Button>
            <Button type="submit" size="xs" disabled={!valid} loading={actions.busy}>
              Rename
            </Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}
