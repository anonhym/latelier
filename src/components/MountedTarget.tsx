import React from 'react';

interface MountedTargetProps {
  /** The element, already on the page, the floating layer belongs to. */
  anchor: React.RefObject<HTMLElement | null>;
  /** Called once the floating layer knows its element, so it can be opened. */
  onAttached: () => void;
  /** Passed in by Mantine's `Tooltip` or `Popover.Target`. */
  ref?: React.Ref<HTMLElement>;
}

/**
 * Stands in for the trigger inside a Mantine `Tooltip` or `Popover.Target`,
 * and hands them an element that is rendered elsewhere. It lets a virtualized
 * row keep its button mounted and add the floating layer beside it on first
 * use, instead of wrapping the button from the start.
 *
 * Why not from the start: Mantine stores the trigger in state, so every
 * mounting tooltip or popover schedules an update from its ref and another
 * from its effects. A steady scroll mounts rows on every frame, and those
 * updates join each frame's commits into one chain that React counts as nested
 * updates. At 50 it throws "Maximum update depth exceeded" and the app goes
 * down. A row that schedules nothing when it mounts ends the chain each frame.
 */
export function MountedTarget({ anchor, onAttached, ref }: MountedTargetProps) {
  React.useImperativeHandle(ref, () => {
    if (!anchor.current) throw new Error('MountedTarget: the anchor must mount before the floating layer');
    return anchor.current;
  }, [anchor]);
  React.useLayoutEffect(() => {
    onAttached();
  }, [onAttached]);
  return null;
}
