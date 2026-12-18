import { Badge, UnstyledButton } from '@mantine/core';
import { themeVars } from '../../theme/themeVars';
import type { ConnectionSummary } from '@shared/types';
import { STATUS_PRESENTATION } from '../../features/connections/connectionStatus';
import { UpdateStatusPill } from '../../features/updates/UpdateStatusPill';

/**
 * The 24px band along the bottom of the window (W01 §14.6): the Focused Tab's
 * Connection on the left and, on the right, the update pill (X22 §4). The
 * result count and pager are the result bar's. Agents live in the sidebar's
 * Agents mode (X30 §10.2); the bar only says that some are connected, and
 * whether one is reading now (X30 §10.3).
 */
export function StatusBar({
  connection,
  agents,
}: {
  connection: ConnectionSummary | null;
  /** The Agent item: its words and what pressing it does. Absent or null text draws nothing. */
  agents?: { text: string | null; onOpen: () => void };
}) {
  const T = themeVars;
  return (
    <div
      data-testid="status-bar"
      style={{
        height: '100%',
        display: 'flex',
        alignItems: 'center',
        gap: T.gapMd,
        padding: '0 10px',
        boxSizing: 'border-box',
        borderTop: `1px solid ${T.border}`,
        background: T.surface,
        fontSize: T.fsXs,
        color: T.textMuted,
        whiteSpace: 'nowrap',
      }}
    >
      {connection && <ConnectionStatus connection={connection} />}
      {agents?.text && (
        <UnstyledButton
          data-testid="status-agents"
          title="Open Agents"
          onClick={agents.onOpen}
          style={{ font: 'inherit', color: 'inherit', whiteSpace: 'nowrap', textDecoration: 'underline', textUnderlineOffset: 2 }}
        >
          {agents.text}
        </UnstyledButton>
      )}
      <UpdateStatusPill />
    </div>
  );
}

function ConnectionStatus({ connection }: { connection: ConnectionSummary }) {
  const T = themeVars;
  const presentation = STATUS_PRESENTATION[connection.status];
  const parts = [connection.name, connection.host];
  if (connection.status === 'connected' && connection.serverVersion) parts.push(`v${connection.serverVersion}`);
  return (
    <span
      data-testid="status-connection"
      style={{ display: 'inline-flex', alignItems: 'center', gap: T.gapXs, minWidth: 0, flex: '0 1 auto', overflow: 'hidden' }}
    >
      <span
        role="img"
        aria-label={presentation.spoken}
        style={{ width: 7, height: 7, borderRadius: '50%', background: presentation.band, flexShrink: 0 }}
      />
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{parts.join(' · ')}</span>
      {connection.readOnly && (
        <Badge size="xs" variant="outline" color="gray" style={{ flexShrink: 0 }}>
          Read-only
        </Badge>
      )}
    </span>
  );
}
