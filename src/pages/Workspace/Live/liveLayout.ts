import type { CSSProperties } from 'react';
import type { LiveOp } from '@shared/types';
import { themeVars } from '../../../theme/themeVars';

export const LIVE_OP_LABEL: Record<LiveOp, string> = {
  insert: 'Insert',
  update: 'Update',
  replace: 'Replace',
  delete: 'Delete',
};

/** The columns the feed's header and its rows share. */
export const LIVE_GRID: CSSProperties = {
  display: 'grid',
  gridTemplateColumns: '14px 96px 76px 120px minmax(0, 1fr)',
  columnGap: themeVars.gapSm,
  alignItems: 'center',
  padding: '0 12px',
  boxSizing: 'border-box',
};
