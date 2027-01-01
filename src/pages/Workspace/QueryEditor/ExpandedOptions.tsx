import React from 'react';
import { themeVars } from '../../../theme/themeVars';
import { useCollectionWorkspace } from '../context';
import { useQueryEditor } from './context';
import { OptionEditor } from './OptionEditor';
import { SortEditor } from './SortEditor';

/** The grid under the row ("Keep options expanded"); nothing while that is off. */
export function ExpandedOptions() {
  const T = themeVars;
  const { state } = useCollectionWorkspace();
  const { sortDropProps, sortDropStyle } = useQueryEditor();
  if (state.optionsExpanded !== true) return null;

  // Shared cell styles for the grid under the row ("Keep options expanded").
  // The label cells are a slightly raised background to read as row headers.
  const gridStyle: React.CSSProperties = {
    display: 'grid',
    gridTemplateColumns: '120px 1fr 64px 152px',
    borderTop: `1px solid ${T.border}`,
  };
  const labelCellStyle: React.CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    padding: '0 12px',
    background: T.surfaceRaised,
    borderRight: `1px solid ${T.border}`,
    fontSize: T.fsXs,
    fontWeight: 700,
    letterSpacing: 0.6,
    textTransform: 'uppercase',
    color: T.textMuted,
  };
  const valueCellStyle: React.CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    padding: '0 10px',
    background: T.surface,
    borderRight: `1px solid ${T.border}`,
    minHeight: 30,
  };
  const valueCellLast: React.CSSProperties = {
    ...valueCellStyle,
    borderRight: 'none',
  };
  return (
    <div id="query-bar-advanced" data-hint-anchor="find.options">
      {/* SORT row — the full width, since a multi-field sort is the longest
          value here. Projection is not in the grid: it is the Project pill. */}
      <div style={{ ...gridStyle, gridTemplateColumns: '120px 1fr' }}>
        {/* W15 §5 — the label cells name the inputs: `aria-labelledby`
            points at the exact text on screen, so the two cannot drift. */}
        <div id="query-bar-sort-label" style={labelCellStyle}>sort</div>
        <div {...sortDropProps} style={{ ...valueCellLast, ...sortDropStyle }}>
          <SortEditor inPill={false} />
        </div>
      </div>

      {/* SKIP + LIMIT row */}
      <div style={gridStyle}>
        <div id="query-bar-skip-label" style={labelCellStyle}>skip</div>
        <div style={valueCellStyle}><OptionEditor optionKey="skip" inPill={false} /></div>
        <div id="query-bar-limit-label" style={labelCellStyle}>limit</div>
        <div style={valueCellLast}><OptionEditor optionKey="limit" inPill={false} /></div>
      </div>

      {/* OPTIONS rows (W14 §9): what the find carries besides its clauses. */}
      <div style={{ ...gridStyle, gridTemplateColumns: '120px 1fr 120px 1fr' }}>
        <div id="query-bar-collation-label" style={labelCellStyle}>collation</div>
        <div style={valueCellStyle}><OptionEditor optionKey="collation" inPill={false} /></div>
        <div id="query-bar-hint-label" style={labelCellStyle}>hint</div>
        <div style={valueCellLast}><OptionEditor optionKey="hint" inPill={false} /></div>
      </div>
      <div style={{ ...gridStyle, gridTemplateColumns: '120px 1fr 120px 1fr' }}>
        <div id="query-bar-maxtime-label" style={labelCellStyle}>maxTimeMS</div>
        <div style={valueCellStyle}><OptionEditor optionKey="maxTimeMS" inPill={false} /></div>
        <div id="query-bar-readpref-label" style={labelCellStyle}>read pref</div>
        <div style={valueCellLast}><OptionEditor optionKey="readPreference" inPill={false} /></div>
      </div>
    </div>
  );
}
