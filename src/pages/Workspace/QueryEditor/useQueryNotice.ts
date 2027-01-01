import React from 'react';
import type { CollectionTabState } from '@shared/types';
import { findProblem } from '../builder';
import { runProblem, runProblemKey, runWarning, type RunProblem } from '../optionPills';
import { NOTICE_IDS } from './constants';

/** The notice under the Filter Bar row: when it is raised, and when it retires. */
export function useQueryNotice(state: CollectionTabState, tabId: string, capMs: number) {
  const { queryRaw, builder } = state;
  // W05 §9.3 — the strip under the row. A notice is raised at a commit point
  // (a blur, a closed popover, a Run attempt), never derived per keystroke:
  // it is a `role="alert"`, and a derived one would announce a half-typed
  // `{age:` on every character and move the rows with it. It is kept with the
  // query it judged, so any later edit, from anywhere, retires it.
  const [raised, setRaised] = React.useState<{
    notice: RunProblem;
    blocking: boolean;
    key: string;
    seq: number;
  } | null>(null);
  const raise = (s: Pick<CollectionTabState, 'queryRaw' | 'builder'>, announce: boolean) => {
    const blocking = runProblem(s);
    const notice = blocking ?? runWarning(s, capMs);
    setRaised((prev) => {
      if (notice === null) return null;
      const key = runProblemKey(s);
      const same = prev?.key === key && prev.notice.message === notice.message;
      // `seq` remounts the alert, so a repeated refused Run is announced
      // again; a blur that changes nothing is not.
      const seq = same && !announce ? prev.seq : (prev?.seq ?? 0) + 1;
      return { notice, blocking: blocking !== null, key, seq };
    });
  };
  // A tab arriving in front is a commit point too: nothing is being typed, and
  // a restored query that cannot run has to say why, since Run is disabled. So
  // is a new Query time limit, which decides whether a maxTimeMS is over it.
  const judging = `${tabId} ${capMs}`;
  const [judged, setJudged] = React.useState<string | null>(null);
  if (judged !== judging) {
    setJudged(judging);
    raise({ queryRaw, builder }, false);
  }
  const shown = raised?.key === runProblemKey({ queryRaw, builder }) ? raised : null;
  // A run the runner refused (Saved or History "Run", the palette) keeps its
  // rows, so the pane has no room to say why. Only until the text can run.
  const refusedRun =
    state.lastRun?.error && state.lastRun.documents.length > 0 && findProblem(state) !== null
      ? state.lastRun.error.message
      : null;
  const noticeId = (clause: RunProblem['clause']) => (shown?.notice.clause === clause ? NOTICE_IDS[clause] : undefined);

  return { raise, shown, refusedRun, noticeId };
}
