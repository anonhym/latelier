import React from 'react';
import { ActionIcon, VisuallyHidden, Tooltip } from '@mantine/core';
import { themeVars } from '../../../theme/themeVars';
import { I } from '../../../icons';
import { notify } from '../../../theme/notifications';
import { getErrorMessage } from '../../../api/atelier';
import { loadBuilderPrefs } from '../../../state/builderPrefs';
import { parseFilter, printFilter, andAtRoot, type GroupNode, type NodePath, type NodeProblem } from '../filterTree';
import { initHistory, pushHistory, undo, redo, canUndo, canRedo, type History } from '../filterHistory';
import { clearFilterStep, peekFilterStep } from '../filterStep';
import { peekFilterRequest, subscribeTabRequests, takeFilterRequest } from '../tabRequest';
import type { SuggestionContext } from '../../../features/fieldSuggestions/types';
import { useCollectionWorkspace } from '../context';
import { useLiveMatchCount } from '../useLiveMatchCount';
import { FilterUndoContext } from './contexts';
import { focusFirstField, focusRowInput } from './focus';
import { GroupView } from './GroupView';
import type { RowNotice } from './rowTypes';
import { problemLabels, rowsSummary, seedTree, type FilterDraft } from './treeRows';
import { WideProvider } from './WideProvider';

interface FilterDrawerProps {
  queryRaw: string;
  /** The tab's persisted draft; read once, to seed (W13 §5.7). */
  filterDraft: FilterDraft | undefined;
  /**
   * Every edit writes the draft; `queryRaw` only when the printed text
   * changed. An outside text edit clears the draft (`undefined`).
   */
  onCommit: (patch: { queryRaw?: string; filterDraft: FilterDraft | undefined }) => void;
  suggestionContext: SuggestionContext | null;
}

/**
 * The recursive filter-tree editor (W13 §5, §6). A *view* of `queryRaw`, not
 * its own source of truth: the local `root` is seeded on mount from the tab's
 * draft when that still matches `queryRaw`, else from `queryRaw` itself
 * (§5.7); re-seeded from `queryRaw` whenever it changes from outside this
 * component (§5.3's reconcile rule); and only ever written back to `queryRaw`
 * through `printFilter`'s fail-closed gate.
 *
 * Remounted (fresh `root`/`lastPrinted`/`problems`/history) whenever the
 * caller changes this component's `key` — done for the tab id (§5.6: two
 * tabs commonly share `queryRaw: '{}'`, so text equality alone can't detect
 * a tab switch) and for each Reset / Saved / Recent load (§5.3's other
 * external-edit triggers), which may coincidentally write the same text
 * the drawer already holds and so wouldn't otherwise be seen as a change.
 */
export function FilterDrawer({ queryRaw, filterDraft, onCommit, suggestionContext }: FilterDrawerProps) {
  const T = themeVars;
  const { meta } = useCollectionWorkspace();
  React.useEffect(() => {
    loadBuilderPrefs().catch((err: unknown) =>
      notify.error(getErrorMessage(err, 'Failed to read the Query Builder settings.')),
    );
  }, []);
  const [seed] = React.useState(() => seedTree(queryRaw, filterDraft));
  // Undo / redo history of the tree (§5.7): in memory only, so a remount (tab
  // switch, Reset, a Saved or Recent load) starts it afresh.
  // A filter the palette replaced while this drawer was closed arrives as one
  // step: what the tab held before, then the new tree.
  const [history, setHistory] = React.useState<History<GroupNode>>(() => {
    const step = peekFilterStep(meta.tabId, queryRaw);
    return step
      ? pushHistory(initHistory(seedTree(step.from.queryRaw, step.from.filterDraft).root), seed.root)
      : initHistory(seed.root);
  });
  // Consumed by the render that read it, so it cannot reach a later drawer.
  // Only that render: one that ran before the replacement landed, with the
  // old text, would otherwise drop the step it is about to need.
  React.useEffect(() => {
    if (peekFilterStep(meta.tabId, queryRaw)) clearFilterStep(meta.tabId);
  });
  const [readOnly, setReadOnly] = React.useState(seed.readOnly);
  const root = history.present;
  const [problems, setProblems] = React.useState<NodeProblem[]>(seed.problems);
  // The text this component itself last wrote (or last reconciled against)
  // — state, not a ref, so the reconcile check below (React's sanctioned
  // "derive state from a changed prop" pattern, see react.dev) can read and
  // update it during render without tripping the no-refs-during-render rule.
  const [lastPrinted, setLastPrinted] = React.useState(queryRaw);
  // The text the tree was last in sync with: the one it was seeded or
  // re-parsed from, or the last one it printed. A blocked tree keeps it while
  // edits to its other rows can't print either, so the tree kept on a return
  // to this text may hold edits the text doesn't: that's fine, since the
  // banner names the rows not applied and the live count is paused until
  // the tree prints again. `null` when the drawer opened frozen with no tree
  // standing for any text (see `seedTree`).
  const [syncedText, setSyncedText] = React.useState<string | null>(seed.syncedText);
  // Frozen on the tab's draft rather than on a tree parsed this session: the
  // bar may have passed through other valid text since the draft was written
  // (while the drawer wasn't mounted), so the banner can't call it the last
  // valid version. Cleared when the bar comes back to the draft's text, and
  // by the re-seed that follows any other clear of the draft (a re-parse of
  // other valid text clears it too).
  const [frozenOnDraft, setFrozenOnDraft] = React.useState(seed.readOnly && seed.syncedText !== null);
  const [activeDropPath, setActiveDropPath] = React.useState<string | null>(null);
  const liveCount = useLiveMatchCount({
    connectionId: meta.connectionId,
    dbName: meta.dbName,
    collection: meta.collection,
    queryRaw,
    // The tree can't be trusted to match `queryRaw`: it's blocked or read-only.
    paused: problems.length > 0 || readOnly,
  });
  // Bumped by the reconcile below, which runs during render and so can't
  // patch the tab itself; the effect after it does, once per bump.
  const [outsideEdits, setOutsideEdits] = React.useState(0);
  const onCommitRef = React.useRef(onCommit);
  React.useEffect(() => {
    onCommitRef.current = onCommit;
  });

  // Single global catch-all for "the drag ended without landing anywhere I
  // control" — cancelled, dropped outside the window, Escape — covering
  // every group/row at once. A per-scope `dragLeave` guard is an easy place
  // to get this wrong, since `dragleave` fires on target change like
  // `mouseout` and its `relatedTarget` doesn't reliably distinguish a real
  // exit from a hand-off to a nested drop target. `dragend` fires once, on
  // the drag source, when the operation terminates for any reason, and
  // bubbles to `document` regardless of where in the tree the pointer last
  // was.
  React.useEffect(() => {
    const clear = () => setActiveDropPath(null);
    document.addEventListener('dragend', clear);
    return () => document.removeEventListener('dragend', clear);
  }, []);

  // §5.3 reconcile rule: only re-seed when `queryRaw` differs from the text
  // this component itself last wrote — that's what lets a pending row
  // survive a same-tab re-render while still following a bar edit /
  // Saved-Recent load / Reset. Adjusted directly in the render body rather
  // than in an effect, so there's no stale-tree frame before the reseed
  // lands.
  // The tab's draft as this component last saw it. The drawer writes one on
  // every edit, so a draft that disappears was cleared either by the
  // drawer's own re-parse below, where seeding again from the same text
  // changes nothing, or from outside: Clear filter, which may write the very
  // text the tree prints to ('{}', when only switched-off or pending rows are
  // left) and so can't be seen by comparing text. Seed afresh, as a remount
  // would.
  const [seenDraft, setSeenDraft] = React.useState(filterDraft);
  const clearedFromOutside = filterDraft !== seenDraft && filterDraft === undefined;
  if (filterDraft !== seenDraft) setSeenDraft(filterDraft);
  if (clearedFromOutside) {
    const fresh = seedTree(queryRaw, undefined);
    setLastPrinted(queryRaw);
    setSyncedText(fresh.syncedText);
    setHistory(
      peekFilterStep(meta.tabId, queryRaw) ? pushHistory(history, fresh.root) : initHistory(fresh.root),
    );
    setReadOnly(fresh.readOnly);
    setFrozenOnDraft(false);
    setProblems([]);
  } else if (queryRaw !== lastPrinted) {
    setLastPrinted(queryRaw);
    const parsed = parseFilter(queryRaw);
    if (queryRaw === syncedText) {
      // The text came back to the one the tree stands for (a typo in the
      // bar, then deleted): keep the tree, with its switched-off, pending and
      // blocked rows, its history and its draft.
      const current = printFilter(history.present);
      setReadOnly(false);
      setFrozenOnDraft(false);
      setProblems(current.ok ? [] : current.problems);
    } else if (parsed.ok) {
      setSyncedText(queryRaw);
      // The text moved under the drawer, so steps recorded against the old
      // tree no longer apply: start the history again from the new one,
      // unless the palette replaced the filter as one undoable step.
      setHistory(
        peekFilterStep(meta.tabId, queryRaw) ? pushHistory(history, parsed.root) : initHistory(parsed.root),
      );
      setReadOnly(false);
      setProblems([]);
      // The outside text replaced the drawer's tree, rows the text can't
      // carry included: drop the tab's draft too, so a later return to the
      // same text can't bring those rows back on the next remount.
      setOutsideEdits((n) => n + 1);
    } else {
      // §6a — invalid JSON in the bar freezes the drawer read-only on the
      // last valid tree rather than blanking it.
      setReadOnly(true);
    }
  }

  React.useEffect(() => {
    if (outsideEdits > 0) onCommitRef.current({ filterDraft: undefined });
  }, [outsideEdits]);

  // The one print-and-commit path for a new tree. The draft is written on
  // every edit (§5.7), recorded against the `queryRaw` that is current once
  // this edit lands, so a pending or switched-off row survives a tab switch.
  const commitRoot = (nextRoot: GroupNode) => {
    const printed = printFilter(nextRoot);
    if (printed.ok) {
      setProblems([]);
      // §5.4 — a pending row (empty field / blank raw json) or a switched-off
      // one prints to the same text as before; leave `queryRaw` out of the
      // patch so "+ Condition" / "+ Raw" truly leaves it untouched.
      setSyncedText(printed.json);
      if (printed.json !== lastPrinted) {
        setLastPrinted(printed.json);
        onCommit({ queryRaw: printed.json, filterDraft: { root: nextRoot, queryRaw: printed.json } });
        return;
      }
    } else {
      // §5.5 — print failed: keep the edit in the local tree, surface the
      // message on the offending row, leave `queryRaw` at its last good
      // value.
      setProblems(printed.problems);
    }
    onCommit({ filterDraft: { root: nextRoot, queryRaw: lastPrinted } });
  };

  const applyEdit = (nextRoot: GroupNode, key?: string) => {
    setHistory((h) => pushHistory(h, nextRoot, key));
    setReadOnly(false);
    commitRoot(nextRoot);
  };

  // The palette's Query… and Filter by field… (X07 §13.6), taken as an edit
  // of this drawer's own: one condition appended at the root, one step of
  // its undo history, the filter already here kept, and nothing run.
  //
  // The caret goes to the new row once the commit that holds it has run, not
  // on the next frame: an edit made from an effect renders in a scheduled
  // task, which can land after that frame, and a frame that finds no row
  // focuses nothing (the palette's own focus return then takes the caret).
  const filterRequest = React.useSyncExternalStore(subscribeTabRequests, () => peekFilterRequest(meta.tabId));
  const pendingFocusRef = React.useRef<{ path: NodePath; which: 'field' | 'value' } | null>(null);
  React.useLayoutEffect(() => {
    const pending = pendingFocusRef.current;
    if (!pending) return;
    pendingFocusRef.current = null;
    focusRowInput(pending.path, pending.which);
  }, [root]);
  React.useEffect(() => {
    if (!filterRequest) return;
    const request = takeFilterRequest(meta.tabId);
    if (!request) return;
    if (!request.node) {
      // Nothing to add: the drawer is already in the DOM.
      focusFirstField();
      return;
    }
    if (readOnly) {
      notify.error("Nothing added — the filter bar's text isn't valid JSON.");
      return;
    }
    const next = andAtRoot(root, request.node);
    pendingFocusRef.current = { path: [next.children.length - 1], which: request.focus };
    // The request comes from outside React (the palette's store) and may be
    // waiting when this drawer mounts, so it lands here, once.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    applyEdit(next);
    // Once per request: the edit reads this render's tree.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterRequest]);

  // Undo and redo commit through the same path as any edit, so the tree
  // they land on is printed, checked and written back like one.
  const undoRef = React.useRef<HTMLButtonElement>(null);
  const redoRef = React.useRef<HTMLButtonElement>(null);
  const stepHistory = (
    step: (h: History<GroupNode>) => History<GroupNode>,
    canStepAgain: (h: History<GroupNode>) => boolean,
    other: React.RefObject<HTMLButtonElement | null>,
  ) => {
    const next = step(history);
    if (next === history) return;
    setHistory(next);
    commitRoot(next.present);
    // The pressed button is about to disable itself, which drops keyboard
    // focus to the page. The other one is always enabled after a step (an
    // undo leaves something to redo, and back), so focus moves there.
    if (!canStepAgain(next)) requestAnimationFrame(() => other.current?.focus());
  };

  // What the rows are handed: functions that never change, reading the last
  // commit, so an edit in one row leaves the others unrendered (#310).
  const latest = React.useRef({ root, applyEdit, undoStep: () => stepHistory(undo, canUndo, redoRef) });
  React.useLayoutEffect(() => {
    latest.current = { root, applyEdit, undoStep: () => stepHistory(undo, canUndo, redoRef) };
  });
  const getRoot = React.useCallback(() => latest.current.root, []);
  const applyRowEdit = React.useCallback((next: GroupNode, key?: string) => latest.current.applyEdit(next, key), []);
  const undoLastEdit = React.useCallback(() => latest.current.undoStep(), []);
  const [notice, setNotice] = React.useState<RowNotice | null>(null);

  // Named for what they undo: a write's own Undo can be on screen at the same
  // time (the toast after a save or delete), and two buttons both called
  // "Undo" would leave a screen-reader user guessing which is which.
  const historyButtons = (
    <span style={{ display: 'inline-flex', gap: T.gapXs }}>
      <Tooltip label="Undo filter edit" withArrow>
        <ActionIcon
          ref={undoRef}
          variant="default"
          size="sm"
          disabled={readOnly || !canUndo(history)}
          onClick={() => stepHistory(undo, canUndo, redoRef)}
          aria-label="Undo filter edit"
        >
          {I.undo}
        </ActionIcon>
      </Tooltip>
      <Tooltip label="Redo filter edit" withArrow>
        <ActionIcon
          ref={redoRef}
          variant="default"
          size="sm"
          disabled={readOnly || !canRedo(history)}
          onClick={() => stepHistory(redo, canRedo, undoRef)}
          aria-label="Redo filter edit"
        >
          {I.redo}
        </ActionIcon>
      </Tooltip>
    </span>
  );

  const liveCountText =
    liveCount.state === 'ok'
      ? `≈${liveCount.count.toLocaleString()} match`
      : liveCount.state === 'counting'
        ? 'Counting…'
        : liveCount.state === 'unavailable'
          ? 'Match count unavailable'
          : '';
  const summary = rowsSummary(root);

  const notApplied = problems.length > 0 ? problemLabels(root, problems).join(', ') : '';
  const frozenText = frozenOnDraft
    ? "Filter text isn't valid JSON — showing this filter as you last left it in the drawer. Fix the text in the bar to edit it."
    : "Filter text isn't valid JSON — the tree below is the last valid version.";

  // Inside the root group's DOM, so a drop on it still lands on the root
  // (ADR 0007: no drop lands outside every group). One fixed line in every state,
  // so the list below always starts at the same place; a state only swaps the
  // text. The frozen-tree sentence is too long for it, so a short form shows and
  // the full one stays in a tooltip and for a screen reader.
  const statusLine = (
    <div
      data-testid="filter-status-line"
      title={readOnly ? frozenText : notApplied || undefined}
      style={{
        flexShrink: 0,
        height: 24,
        boxSizing: 'border-box',
        padding: '0 10px',
        fontSize: T.fsXs,
        lineHeight: '22px',
        color: T.textMuted,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
        borderTop: `1px solid ${T.border}`,
        borderBottom: `1px solid ${T.border}`,
      }}
    >
      {problems.length > 0 && !readOnly && (
        <span role="status" style={{ color: T.redText }}>
          ⚠ {problems.length} not applied: {notApplied}
        </span>
      )}
      {readOnly && (
        <span role="alert" style={{ color: T.warnText }}>
          <span aria-hidden="true">
            {frozenOnDraft ? 'Invalid text. Fix it in the bar to edit.' : 'Invalid text. Showing last valid filter.'}
          </span>
          <VisuallyHidden>{frozenText}</VisuallyHidden>
        </span>
      )}
      {problems.length === 0 && !readOnly && (
        <>
          {/* `aria-live` without `role="status"`: the banner above is the
              drawer's status role, and a count is not a problem report. Only
              the count is live, so a keystroke in a row announces nothing. */}
          <span aria-live="polite">{liveCountText}</span>
          {liveCountText && summary && ' · '}
          {summary}
        </>
      )}
    </div>
  );

  return (
    <WideProvider>
    <FilterUndoContext.Provider value={undoLastEdit}>
    <GroupView
      node={root}
      path={[]}
      getRoot={getRoot}
      applyEdit={applyRowEdit}
      problems={problems}
      readOnly={readOnly}
      activeDropPath={activeDropPath}
      setActiveDropPath={setActiveDropPath}
      isRoot
      suggestionContext={suggestionContext}
      headerExtra={historyButtons}
      statusLine={statusLine}
      notice={notice !== null && notice.root === root ? notice : null}
      setNotice={setNotice}
    />
    </FilterUndoContext.Provider>
    </WideProvider>
  );
}
