import type React from 'react';
import { themeVars } from '../../../theme/themeVars';

const T = themeVars;

/** An option input: borderless in a grid cell, boxed in a pill's popover. */
export const inputStyle = (inPill: boolean, invalid: boolean): React.CSSProperties => ({
  fontFamily: '"JetBrains Mono", monospace',
  fontSize: T.fsXs,
  background: 'transparent',
  color: T.text,
  outline: 'none',
  ...(inPill
    ? {
        width: '100%',
        boxSizing: 'border-box',
        padding: '4px 6px',
        border: `1px solid ${invalid ? T.warn : T.border}`,
        borderRadius: T.rs,
      }
    : {
        flex: 1,
        minWidth: 0,
        padding: '4px 0',
        border: 'none',
        borderBottom: `1px solid ${invalid ? T.warn : 'transparent'}`,
      }),
});
