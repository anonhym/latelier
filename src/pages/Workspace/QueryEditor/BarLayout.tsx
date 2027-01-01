import React from 'react';
import { themeVars } from '../../../theme/themeVars';
import { useQueryEditor } from './context';
import { barGroupStyle } from './barStyles';

/** The Filter Bar row (W05 §9.1, §10): the filter in a box, the query's
    options as one attached group, then Builder, Save and Queries, and Run. */
export function FilterBarRow({ children }: { children: React.ReactNode }) {
  const T = themeVars;
  const { layout } = useQueryEditor();
  return (
    <div
      data-testid="filter-bar-row"
      style={{
        position: 'relative',
        display: 'flex',
        flexWrap: layout.wrap ? 'wrap' : 'nowrap',
        alignItems: 'flex-start',
        columnGap: T.gapSm,
        padding: '0 8px 0 12px',
      }}
    >
      {children}
    </div>
  );
}

/** Builder · Save | Queries · the page-reset icon · Run (split). */
export function FilterBarActions({ children }: { children: React.ReactNode }) {
  const T = themeVars;
  const { layout } = useQueryEditor();
  return (
    <div
      data-testid="query-bar-actions"
      style={{ ...barGroupStyle(layout), gap: T.gapSm, marginLeft: 'auto', flexShrink: 0 }}
    >
      {children}
    </div>
  );
}

/** The rule between two groups of the row; gone once Run has collapsed. */
export function FilterBarDivider() {
  const T = themeVars;
  const { layout } = useQueryEditor();
  if (layout.runCompact) return null;
  return (
    <span
      aria-hidden="true"
      data-testid="filter-bar-divider"
      style={{ width: 1, height: 20, background: T.border, flexShrink: 0, alignSelf: 'center' }}
    />
  );
}

/** The divider between the option pills and the actions, which are not one group. */
export function FilterBarGroupDivider() {
  const { layout } = useQueryEditor();
  if (layout.runCompact) return null;
  return (
    <div style={{ ...barGroupStyle(layout), flexShrink: 0 }}>
      <FilterBarDivider />
    </div>
  );
}
