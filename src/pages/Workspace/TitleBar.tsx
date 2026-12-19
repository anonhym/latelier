import { ActionIcon, Group, Tooltip } from '@mantine/core';
import { themeVars } from '../../theme/themeVars';
import { I } from '../../icons';
import { DRAG, NO_DRAG } from './appRegion';
import { SearchField } from './StripControls';
import { TrafficLightInset } from './NavTopRow';

interface TitleBarProps {
  onOpenSettings: () => void;
  onOpenPalette: () => void;
}

/**
 * The welcome canvas's bar (C03 §13.1): with nothing saved there is no
 * navigator or tab strip, so the window's drag area, search and Settings sit
 * in this 40px row. Everywhere else the navigator's top row and the tab strip
 * are the window's top (W01 §16.7).
 */
export function TitleBar({ onOpenSettings, onOpenPalette }: TitleBarProps) {
  const T = themeVars;
  return (
    <Group
      gap={themeVars.gapSm}
      wrap="nowrap"
      style={{
        height: 40,
        padding: '0 14px',
        borderBottom: `1px solid ${T.border}`,
        background: T.surface,
        flexShrink: 0,
        ...DRAG,
      }}
    >
      <TrafficLightInset />
      {/* Plain drag spacer, not a no-drag Group: a flex:1 no-drag box made the whole middle of the bar undraggable. */}
      <div style={{ flex: 1 }} />
      <SearchField onOpenPalette={onOpenPalette} width={320} />
      <Tooltip label="Settings" withArrow>
        <ActionIcon variant="default" size="md" onClick={onOpenSettings} aria-label="Open settings" style={NO_DRAG}>
          {I.gear}
        </ActionIcon>
      </Tooltip>
    </Group>
  );
}
