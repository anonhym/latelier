import React from 'react';
import { Tooltip, VisuallyHidden } from '@mantine/core';
import { IconDatabase, IconPlugConnected } from '@tabler/icons-react';
import { themeVars } from '../../theme/themeVars';
import { ACTIVE_TAB_SHADOW } from '../../pages/Workspace/activeTabStyle';
import { formatShortcut } from '../../commands/shortcutLabel';
import { isMacRenderer } from '../../utils/platform';
import { needsYouLabel } from './needsYou';
import type { SidebarMode } from './useSidebarMode';

/** The count pill of Needs you, on the switch and on Home's row; nothing at zero. */
export function NeedsYouBadge({ count, tone = 'accent' }: { count: number; tone?: 'accent' | 'warn' }) {
  if (count <= 0) return null;
  return (
    <>
      <span
        aria-hidden="true"
        data-testid="needs-you-badge"
        style={{
          fontSize: themeVars.fsXs,
          fontWeight: 600,
          lineHeight: '16px',
          minWidth: 16,
          height: 16,
          borderRadius: 8,
          padding: '0 5px',
          boxSizing: 'border-box',
          textAlign: 'center',
          background: tone === 'warn' ? themeVars.warn : themeVars.accent,
          color: tone === 'warn' ? themeVars.onWarn : '#fff',
          display: 'inline-block',
        }}
      >
        {count}
      </span>
      <VisuallyHidden>{needsYouLabel(count)}</VisuallyHidden>
    </>
  );
}

const MODES: ReadonlyArray<SidebarMode> = ['databases', 'agents'];

/**
 * The compact mode switch (X30 §2): a right-aligned pair of 24px icon tabs, a
 * tablist with one tab stop, arrow keys moving and choosing. Each tab's name is
 * visually hidden text; the Agents tab carries the Needs you count as a badge
 * over its corner. It sizes itself and assumes no placement; `compact` trims its
 * spacing for the navigator's top row.
 */
export function AgentsModeSwitch({
  mode,
  onChange,
  needsYou,
  compact = false,
}: {
  mode: SidebarMode;
  onChange: (mode: SidebarMode) => void;
  needsYou: number;
  /** Tight spacing (4px gap, 8px right pad) for a row that must fit a 160px navigator beside the inset and toggle. */
  compact?: boolean;
}) {
  const T = themeVars;
  const refs = React.useRef<Record<SidebarMode, HTMLButtonElement | null>>({ databases: null, agents: null });
  const shortcut = formatShortcut('⌘⇧A', isMacRenderer());

  const onKeyDown = (e: React.KeyboardEvent) => {
    const at = MODES.indexOf(mode);
    let next: SidebarMode | null = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = MODES[(at + 1) % MODES.length]!;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = MODES[(at + MODES.length - 1) % MODES.length]!;
    else if (e.key === 'Home') next = MODES[0]!;
    else if (e.key === 'End') next = MODES[MODES.length - 1]!;
    if (!next) return;
    e.preventDefault();
    if (next !== mode) onChange(next);
    refs.current[next]?.focus();
  };

  const segment = (m: SidebarMode, label: string) => {
    const selected = m === mode;
    const Icon = m === 'agents' ? IconPlugConnected : IconDatabase;
    return (
      <Tooltip label={`${label} · ${shortcut} switches`} withArrow openDelay={400}>
        <button
          ref={(el) => {
            refs.current[m] = el;
          }}
          type="button"
          role="tab"
          id={`sidebar-mode-${m}`}
          aria-selected={selected}
          tabIndex={selected ? 0 : -1}
          data-hint-anchor={m === 'agents' ? 'agents.share' : undefined}
          onClick={() => {
            if (!selected) onChange(m);
          }}
          style={{
            position: 'relative',
            width: 24,
            height: 24,
            padding: 0,
            flexShrink: 0,
            border: 0,
            borderRadius: T.rx,
            background: 'transparent',
            color: selected ? T.text : T.textMuted,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: 'pointer',
            boxShadow: selected ? ACTIVE_TAB_SHADOW : undefined,
          }}
        >
          <Icon size={16} stroke={selected ? 2 : 1.5} aria-hidden="true" />
          <VisuallyHidden>{label}</VisuallyHidden>
          {m === 'agents' && needsYou > 0 && (
            <span style={{ position: 'absolute', top: -6, right: -8, lineHeight: 0 }}>
              <NeedsYouBadge count={needsYou} />
            </span>
          )}
        </button>
      </Tooltip>
    );
  };

  return (
    <div
      role="tablist"
      aria-label="Sidebar mode"
      data-testid="sidebar-mode-switch"
      // Focusable by script only, as its key handler requires; Tab still lands on the selected tab.
      tabIndex={-1}
      onKeyDown={onKeyDown}
      style={{
        height: 36,
        flexShrink: 0,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'flex-end',
        gap: compact ? 4 : T.gapMd,
        padding: compact ? '0 8px 0 0' : '0 14px',
        boxSizing: 'border-box',
      }}
    >
      {segment('databases', 'Databases')}
      {segment('agents', 'Agents')}
    </div>
  );
}
