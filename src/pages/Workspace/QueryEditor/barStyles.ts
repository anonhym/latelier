import type React from 'react';
import type { FilterBarLayout } from '../toolbarLayout';

/**
 * Every group in the row is one line of the row's own 44px (36 once the
 * controls move to a second line), so the row keeps its height.
 */
export const barGroupStyle = (layout: FilterBarLayout): React.CSSProperties => ({
  display: 'flex',
  alignItems: 'center',
  minHeight: layout.wrap ? 36 : 44,
});
