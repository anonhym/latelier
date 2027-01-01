import React from 'react';
import { themeVars } from '../../../theme/themeVars';
import { liveValidity } from '../../../utils/shellSyntax';
import { stripText } from '../optionPills';
import { useCollectionWorkspace } from '../context';
import { useQueryEditor } from './context';
import { NOTICE_IDS } from './constants';

// X14 §11 — beside text the transform will rewrite, where a refusal would sit.
const SHELL_SYNTAX_NOTE = 'mongosh syntax — rewritten as EJSON when you run';

/** The strip (W05 §9.3): why the query cannot run, or what it runs as,
    whole and wrapped. Its neighbours wait their turn: one at a time. */
export function QueryNotices() {
  const T = themeVars;
  const { state } = useCollectionWorkspace();
  const { shown, refusedRun } = useQueryEditor();
  const liveFilter = React.useMemo(() => liveValidity(state.queryRaw), [state.queryRaw]);

  return shown ? (
    <div
      key={`${NOTICE_IDS[shown.notice.clause]}-${shown.seq}`}
      id={NOTICE_IDS[shown.notice.clause]}
      role="alert"
      data-testid="query-bar-strip"
      data-tone={shown.blocking ? 'error' : 'warn'}
      style={{
        padding: '4px 12px',
        borderTop: `1px solid ${shown.blocking ? T.redBorder : T.warnBorder}`,
        background: shown.blocking ? T.redSoft : T.warnSoft,
        color: shown.blocking ? T.redText : T.warnText,
        fontSize: T.fsXs,
        lineHeight: 1.5,
        overflowWrap: 'anywhere',
      }}
    >
      <span aria-hidden="true">⚠ </span>
      {stripText(shown.notice)}
    </div>
  ) : refusedRun ? (
    <div
      id="query-bar-run-refused"
      role="alert"
      data-testid="query-bar-strip"
      data-tone="error"
      style={{
        padding: '4px 12px',
        borderTop: `1px solid ${T.redBorder}`,
        background: T.redSoft,
        color: T.redText,
        fontSize: T.fsXs,
        lineHeight: 1.5,
        overflowWrap: 'anywhere',
      }}
    >
      <span aria-hidden="true">⚠ </span>
      {refusedRun}
    </div>
  ) : (
    liveFilter.repaired &&
    liveFilter.runnable && (
      // Not an alert: nothing is wrong, and it shows while the user types.
      <div
        data-testid="query-bar-syntax-note"
        style={{
          padding: '4px 12px',
          borderTop: `1px solid ${T.border}`,
          color: T.textMuted,
          fontSize: T.fsXs,
          lineHeight: 1.5,
        }}
      >
        {SHELL_SYNTAX_NOTE}
      </div>
    )
  );
}
