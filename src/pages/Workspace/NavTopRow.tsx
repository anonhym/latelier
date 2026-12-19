import React from 'react';
import { ActionIcon, Tooltip } from '@mantine/core';
import { themeVars } from '../../theme/themeVars';
import { I } from '../../icons';
import { formatShortcut } from '../../commands/shortcutLabel';
import { isMacRenderer } from '../../utils/platform';
import { AgentsModeSwitch } from '../../features/agents/AgentsModeSwitch';
import type { SidebarMode } from '../../features/agents/useSidebarMode';
import { DRAG, NO_DRAG, TOP_ROW_HEIGHT, TRAFFIC_LIGHT_INSET } from './appRegion';

export interface SidebarToggleProps {
  sidebarCollapsed: boolean;
  /** `hadFocus`: the toggle held focus when it was pressed, so its twin takes focus after the swap. */
  onToggle: (hadFocus: boolean) => void;
}

/**
 * The sidebar toggle. It lives in the navigator's top row, or in the strip's
 * lead while the sidebar is collapsed: one of the two is mounted, never both.
 */
export const SidebarToggle = React.forwardRef<HTMLButtonElement, SidebarToggleProps>(function SidebarToggle(
  { sidebarCollapsed, onToggle },
  ref,
) {
  return (
    <Tooltip label={`Toggle sidebar ${formatShortcut('⌘B', isMacRenderer())}`} withArrow>
      <ActionIcon
        ref={ref}
        variant="subtle"
        color="gray"
        size="md"
        onClick={(e) => onToggle(document.activeElement === e.currentTarget)}
        aria-label="Toggle sidebar"
        aria-pressed={!sidebarCollapsed}
        style={NO_DRAG}
      >
        {I.sidebar}
      </ActionIcon>
    </Tooltip>
  );
});

/** The traffic-light inset: empty, and part of the drag area. */
export function TrafficLightInset() {
  return <div data-testid="traffic-light-inset" style={{ width: TRAFFIC_LIGHT_INSET, flexShrink: 0, alignSelf: 'stretch', ...DRAG }} />;
}

/**
 * The navigator's top row (W01 §16.7), level with the tab strip: the
 * traffic-light inset and the sidebar toggle on the left, a drag spacer, and
 * the Databases | Agents switch on the right. The row drags the window; each
 * control opts out.
 */
export function NavTopRow({
  toggle,
  mode,
  onMode,
  needsYou,
}: {
  /** The mounted SidebarToggle. */
  toggle: React.ReactNode;
  mode: SidebarMode;
  onMode: (mode: SidebarMode) => void;
  needsYou: number;
}) {
  const T = themeVars;
  return (
    <div
      data-testid="nav-top-row"
      style={{
        height: TOP_ROW_HEIGHT,
        display: 'flex',
        alignItems: 'center',
        borderBottom: `1px solid ${T.border}`,
        boxSizing: 'border-box',
        flexShrink: 0,
        ...DRAG,
      }}
    >
      <TrafficLightInset />
      {toggle}
      <div data-testid="nav-drag-spacer" style={{ flex: 1, minWidth: 0, alignSelf: 'stretch', ...DRAG }} />
      <div style={{ display: 'flex', flexShrink: 0, ...NO_DRAG }}>
        <AgentsModeSwitch mode={mode} onChange={onMode} needsYou={needsYou} />
      </div>
    </div>
  );
}
