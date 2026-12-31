import React from 'react';
import { Tooltip } from '@mantine/core';
import { MountedTarget } from './MountedTarget';

const OPEN_DELAY_MS = 400;

interface TriggerProps {
  ref?: React.Ref<HTMLButtonElement>;
  'aria-describedby'?: string;
  onMouseEnter?: React.MouseEventHandler;
  onMouseLeave?: React.MouseEventHandler;
  onFocus?: React.FocusEventHandler;
  onBlur?: React.FocusEventHandler;
}

interface RowTooltipProps {
  label: string;
  /** One button. Its ref and the handlers in `TriggerProps` are taken over. */
  children: React.ReactElement<TriggerProps>;
}

/**
 * A tooltip for a button inside a virtualized row. It looks and behaves like
 * the app's other tooltips, but a row that is only scrolled past costs no
 * floating layer and schedules no update (see `MountedTarget`). The layer
 * mounts when the tooltip is first due, not on hover: rows sliding under a
 * resting pointer are hovered too.
 */
export function RowTooltip({ label, children }: RowTooltipProps) {
  const anchor = React.useRef<HTMLButtonElement>(null);
  const timer = React.useRef<number | undefined>(undefined);
  const labelId = React.useId();
  const [opened, setOpened] = React.useState(false);
  const [mounted, setMounted] = React.useState(false);
  const [attached, setAttached] = React.useState(false);
  const attach = React.useCallback(() => setAttached(true), []);

  const show = () => {
    setMounted(true);
    setOpened(true);
  };
  const hide = () => {
    window.clearTimeout(timer.current);
    setOpened(false);
  };

  React.useEffect(() => () => window.clearTimeout(timer.current), []);

  React.useEffect(() => {
    if (!opened) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpened(false);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [opened]);

  return (
    <>
      {React.cloneElement(children, {
        ref: anchor,
        'aria-describedby': opened ? labelId : undefined,
        onMouseEnter: () => {
          window.clearTimeout(timer.current);
          timer.current = window.setTimeout(show, OPEN_DELAY_MS);
        },
        onMouseLeave: hide,
        // Keyboard focus only, like the theme's tooltips: a click focuses too.
        onFocus: (e) => {
          if (e.currentTarget.matches(':focus-visible')) show();
        },
        onBlur: hide,
      })}
      {mounted && (
        <Tooltip label={<span id={labelId}>{label}</span>} withArrow opened={opened && attached}>
          <MountedTarget anchor={anchor} onAttached={attach} />
        </Tooltip>
      )}
    </>
  );
}
