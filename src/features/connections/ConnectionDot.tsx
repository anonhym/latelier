import { isDormant } from '../../state/connections';
import { liftedColor } from '../../pages/Workspace/activeTabStyle';
import { themeVars } from '../../theme/themeVars';
import type { ConnectionSummary } from '@shared/types';

/**
 * A Connection's colour as its tab dots draw it: filled while it is open,
 * connecting or failed, a hollow ring once it is closed. Decorative: whatever
 * draws it says the status in words too.
 */
export function ConnectionDot({ connection, testId }: { connection: ConnectionSummary; testId?: string }) {
  const color = liftedColor(connection.color || themeVars.border);
  const closed = isDormant(connection);
  return (
    <span
      aria-hidden
      data-testid={testId}
      style={{
        flexShrink: 0,
        width: 8,
        height: 8,
        borderRadius: '50%',
        boxSizing: 'border-box',
        background: closed ? 'transparent' : color,
        border: closed ? `1.5px solid ${color}` : 'none',
      }}
    />
  );
}
