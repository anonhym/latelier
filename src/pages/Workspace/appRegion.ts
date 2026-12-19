import type React from 'react';

/**
 * Electron's window-drag regions. A drag box drags the window from every point
 * inside it, its children included, unless a child opts out with NO_DRAG; so a
 * row is DRAG and each control in it is NO_DRAG. Never put NO_DRAG on a flex-1
 * box: that made the whole middle of the old title bar undraggable.
 */
export const DRAG = { WebkitAppRegion: 'drag' } as React.CSSProperties;
export const NO_DRAG = { WebkitAppRegion: 'no-drag' } as React.CSSProperties;

/** The room macOS draws its traffic lights in, at the window's top-left: the lights end near x=68, so this leaves a 16px gap before the first control. */
export const TRAFFIC_LIGHT_INSET = 84;

/** The leading pad of a top row off macOS, where no traffic lights are drawn. */
export const LEADING_PAD = 10;

/** The height of the window's top row: the navigator's top row and the tab strip, level with each other. */
export const TOP_ROW_HEIGHT = 44;
