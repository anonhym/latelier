import React from 'react';
import { Button, Popover } from '@mantine/core';
import { themeVars } from '../../../theme/themeVars';
import { PILL_LOOK, type OptionPill } from '../optionPills';
import { EDITOR_IDS, PILL_HEIGHT } from './constants';

/** A pill in the unfolded group: shrinks to an ellipsis rather than push the row past its width. */
const OPTION_PILL_BOUNDS: React.CSSProperties = { flexShrink: 1, minWidth: 40, maxWidth: 160 };
const OPTION_PILL_STYLES = {
  inner: { minWidth: 0 },
  label: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' },
};

// A stable ref callback: an option's editor takes the focus when its popover
// mounts it. On the editor's wrapper, since the autocomplete input keeps its
// own ref object.
const focusEditorOnMount = (el: HTMLElement | null) => el?.querySelector<HTMLElement>('input, select')?.focus();

/**
 * One option pill and the popover holding that option's editor (W05 §9.2).
 * Focus is handled here rather than by Mantine: the editor takes it on open,
 * and Mantine's own return target is captured too late to be the pill then.
 */
export function OptionPopover({
  pill,
  opened,
  onOpen,
  onClose,
  onRun,
  buttonRef,
  target,
  children,
}: {
  pill: OptionPill;
  opened: boolean;
  onOpen: () => void;
  /** `refocus` when the keyboard closed it, so the focus has somewhere to go. */
  onClose: (refocus: boolean) => void;
  onRun: () => void;
  buttonRef: (el: HTMLButtonElement | null) => void;
  /** Anchors the editor to this instead of the pill, which is how the folded `Options` pill opens one. */
  target?: React.ReactElement;
  children: React.ReactNode;
}) {
  const T = themeVars;
  return (
    <Popover
      opened={opened}
      onChange={(next) => (next ? onOpen() : onClose(false))}
      position="bottom-start"
      shadow="md"
      width={320}
      withinPortal
      // Layered by hand below: an open suggestion list takes Escape first.
      closeOnEscape={false}
      returnFocus={false}
    >
      <Popover.Target>
        {target ?? (
          <Button
            ref={buttonRef}
            {...PILL_LOOK[pill.status]}
            size="compact-xs"
            h={PILL_HEIGHT}
            data-testid={`option-pill-${pill.key}`}
            data-status={pill.status}
            // A controlled Popover's target does not toggle by itself.
            onClick={() => (opened ? onClose(false) : onOpen())}
            // A set option's label is bounded so the row never outgrows its
            // width-only budget (W05 §10.3); the whole label is its tooltip.
            title={pill.label}
            style={OPTION_PILL_BOUNDS}
            styles={OPTION_PILL_STYLES}
          >
            {pill.label}
          </Button>
        )}
      </Popover.Target>
      <Popover.Dropdown
        p="xs"
        onKeyDown={(e) => {
          // `defaultPrevented`: an open suggestion list already took the key.
          if (e.defaultPrevented) return;
          if (e.key === 'Escape') {
            e.stopPropagation();
            onClose(true);
          } else if (e.key === 'Enter') {
            // The panel-level ⌘↵ skips anything inside a dialog, and this is one.
            e.preventDefault();
            e.stopPropagation();
            onClose(true);
            if (e.metaKey || e.ctrlKey) onRun();
          }
        }}
      >
        <div
          id={`query-bar-${EDITOR_IDS[pill.key as keyof typeof EDITOR_IDS]}-label`}
          style={{ fontSize: T.fsXs, fontWeight: 600, color: T.textMuted, marginBottom: 4 }}
        >
          {pill.name}
        </div>
        <div ref={focusEditorOnMount}>{children}</div>
      </Popover.Dropdown>
    </Popover>
  );
}
