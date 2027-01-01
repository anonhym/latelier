import React from 'react';
import { themeVars } from '../../../theme/themeVars';
import { useShellSyntaxField } from '../useShellSyntaxField';
import { DRAGGED_FIELD_MIME, type DraggedField } from '../builder';
import { optionPills, runProblem, type OptionKey } from '../optionPills';
import type { SuggestionContext } from '../../../features/fieldSuggestions/types';
import { useCollectionWorkspace } from '../context';
import { pathRefusal } from '../literalField';
import { notify } from '../../../theme/notifications';
import { consumeTabRequest, subscribeTabRequests, tabRequested } from '../tabRequest';
import { useLatest } from '../../../commands/useLatest';
import type { CodeLang } from '../../../utils/driverCode';
import { copyQueryAsCode } from '../copyQueryCode';
import { filterBarLayout } from '../toolbarLayout';
import { limitExplanation } from '../queryCaps';
import { useQueryTimeLimit } from '../../../state/queryTimeLimit';
import { useProjectionDraft } from '../useProjectionDraft';
import type { CollectionTabState, ExplainVerbosity } from '@shared/types';
import { useQueryNotice } from './useQueryNotice';

/**
 * The state the query editor's slots share: the drafts Run has to settle, the
 * raised notice, which option's editor is open, and how the row has collapsed.
 * Called once, by `QueryEditorRoot`.
 */
export function useQueryEditorController(
  suggestionContext: SuggestionContext | null,
  runShortcutRef: React.Ref<() => void> | undefined,
  rootRef: React.RefObject<HTMLDivElement | null>,
  rootWidth: number | null,
) {
  const T = themeVars;
  const { state, actions, meta } = useCollectionWorkspace();
  const isLoading = meta.isLoading;
  const onPatch = actions.patch;
  const onRun = actions.run;
  const queryRaw = state.queryRaw;
  const builder = state.builder;
  const expanded = state.optionsExpanded === true;

  // X14 §11 — every check that runs while the user types judges the text as
  // the Shell Syntax transform would leave it: `{status: 'shipped'}` runs on
  // ⌘↵, so nothing here may call it invalid. `runProblem` is the Run gate, the
  // Run label and the strip's sentence, so the three cannot disagree.
  // `findProblem` stays the strict rule for the paths with no button.
  const problem = React.useMemo(() => runProblem({ queryRaw, builder }), [queryRaw, builder]);
  const timeLimit = useQueryTimeLimit();
  const capMs = timeLimit * 1000;
  const limitHelp = limitExplanation(timeLimit);
  const pills = React.useMemo(
    () => optionPills({ builder, page: state.page, pageSize: state.pageSize }, capMs),
    [builder, state.page, state.pageSize, capMs],
  );
  const pillOf = (key: OptionKey) => pills.find((p) => p.key === key)!;
  const canRun = !isLoading && problem === null;

  // X14 §2 — Shell Syntax becomes Canonical EJSON on blur, in the box the
  // user typed it in. Not per keystroke: a per-keystroke rewrite fights the
  // user mid-word. The seam patches only for a real repair, so text that
  // already parses strictly is byte-identical afterwards — spacing and key
  // order untouched — and a failed transform leaves the text as typed with
  // the Run gate still closed.
  //
  // Safe to compose with the autocomplete's own blur: the suggestion popover
  // preventDefaults its `onMouseDown` (`SuggestionPopover.tsx`), so picking a
  // suggestion never blurs the textarea in the first place.
  const filterField = useShellSyntaxField({
    value: queryRaw,
    commit: (next) => onPatch({ queryRaw: next }),
  });
  // X14 §3 — the sort field's half, same glue and same conversion point.
  const sortField = useShellSyntaxField({
    value: builder.sort,
    commit: (next) => onPatch({ builder: { ...builder, sort: next } }),
  });

  const { raise, shown, refusedRun, noticeId } = useQueryNotice(state, meta.tabId, capMs);

  /** Repairs the filter and the sort, and hands back the query to act on this tick: a patch lands async. */
  const settle = (): Pick<CollectionTabState, 'queryRaw' | 'builder'> => {
    const filter = filterField.commitNow();
    const sort = sortField.repairNow();
    const next = sort.text === builder.sort ? builder : { ...builder, sort: sort.text };
    if (next !== builder) onPatch({ builder: next });
    return { queryRaw: filter.text, builder: next };
  };

  const handleSortChange = (v: string) => {
    onPatch({ builder: { ...builder, sort: v } });
  };
  const handleSortBlur = () => {
    const { text } = sortField.commitNow();
    raise({ queryRaw, builder: text === builder.sort ? builder : { ...builder, sort: text } }, false);
  };
  /** The other option inputs commit as they are typed; leaving one is still a commit point. */
  const handleOptionBlur = () => raise({ queryRaw, builder }, false);

  // A field dropped on the sort (ADR 0007 item 4) always sorts it ascending
  // and replaces any sort there: ascending is the first step of the header's
  // cycle, and a drop that flipped or cleared would let re-dropping the same
  // field silently remove the sort.
  const [sortDropActive, setSortDropActive] = React.useState(false);
  const acceptsField = (e: React.DragEvent) => e.dataTransfer.types.includes(DRAGGED_FIELD_MIME);
  const handleSortDragOver = (e: React.DragEvent) => {
    if (!acceptsField(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    if (!sortDropActive) setSortDropActive(true);
  };
  const handleSortDrop = (e: React.DragEvent) => {
    if (!acceptsField(e)) return;
    e.preventDefault();
    setSortDropActive(false);
    // `null` and bare scalars parse too; the field check below refuses them.
    let dragged: DraggedField | null;
    try {
      dragged = JSON.parse(e.dataTransfer.getData(DRAGGED_FIELD_MIME)) as DraggedField;
    } catch {
      return;
    }
    if (typeof dragged?.field !== 'string') return;
    const refused = pathRefusal('sort', dragged.field, dragged.segments);
    if (refused) {
      notify.error(`Sort not changed. ${refused}`);
      return;
    }
    handleSortChange(JSON.stringify({ [dragged.field]: 1 }));
  };
  const sortDropProps = {
    'data-testid': 'query-bar-sort-drop',
    onDragOver: handleSortDragOver,
    onDragLeave: () => setSortDropActive(false),
    onDrop: handleSortDrop,
  };
  const sortDropStyle: React.CSSProperties | null = sortDropActive
    ? { background: T.accentSoft, outline: `1.5px dashed ${T.accent}` }
    : null;

  // Run, from the button, its menu and the Documents view's ⌘/Ctrl+Enter. No
  // blur has run when a key is pressed, so every draft is repaired before the
  // gate, never after it: gating the raw text would refuse `{age: {$gt: 60}}`
  // or a `{name: 1}` sort. Patches land async, so the repaired values also
  // ride along as the `run` override. A refused press raises the strip.
  //
  // The projection is not settled here: its draft lives in the Project pill,
  // whose dropdown is a dialog the panel-level ⌘↵ skips, so that control runs
  // its own ⌘↵ with the draft settled.
  const runNow = () => {
    if (isLoading) return;
    const next = settle();
    raise(next, true);
    if (runProblem(next) === null) onRun(next);
  };
  React.useImperativeHandle(runShortcutRef, () => runNow);

  // X14 — Explain reads through the repair, like every other surface.
  const onExplain = (verbosity: ExplainVerbosity) => {
    if (isLoading) return;
    const next = settle();
    raise(next, true);
    if (runProblem(next) !== null) return;
    // The Inspector's Plan tab (W05 §9.7), which reads the query just settled.
    actions.openPlan?.({ verbosity });
  };

  // W05 §9.5 — Copy query as…, through the same repair: the filter as typed
  // (`{status: 'shipped'}`) copies as the query that runs.
  const onCopyAs = (lang: CodeLang) => {
    const next = settle();
    raise(next, true);
    if (runProblem(next) !== null) return;
    copyQueryAsCode(lang, { ...state, ...next }, meta.collection);
  };

  // The palette's Explain query on this tab: this menu's first item, once.
  const explainRequested = React.useSyncExternalStore(subscribeTabRequests, () =>
    tabRequested('explain', meta.tabId),
  );
  const onExplainRef = useLatest(onExplain);
  React.useEffect(() => {
    if (!explainRequested) return;
    consumeTabRequest('explain', meta.tabId);
    onExplainRef.current('queryPlanner');
  }, [explainRequested, meta.tabId, onExplainRef]);

  // Which option's editor is open, with the tab it was opened on: the bar
  // never remounts, so tab A's open popover must not reappear over tab B.
  const [openOption, setOpenOption] = React.useState<{ tabId: string; key: OptionKey } | null>(null);
  // Project's draft is kept here, not in its control: the control is drawn in
  // the pill group or under the folded pill, and a resize across the fold
  // swaps one for the other.
  const projection = useProjectionDraft();
  const openKey = openOption?.tabId === meta.tabId ? openOption.key : null;
  const pillRefs = React.useRef(new Map<OptionKey, HTMLButtonElement | null>());
  const foldedPillRef = React.useRef<HTMLButtonElement | null>(null);
  const openPill = (key: OptionKey) => setOpenOption({ tabId: meta.tabId, key });
  const closePill = (key: OptionKey, refocus: boolean) => {
    setOpenOption(null);
    // Closing is a commit point, and the editor's own blur may never fire:
    // the dropdown unmounts under it.
    if (key === 'sort') handleSortBlur();
    else handleOptionBlur();
    // The folded `Options` pill is where an editor opened from its menu is anchored.
    const pill = pillRefs.current.get(key) ?? foldedPillRef.current;
    if (refocus) pill?.focus();
    // A click that closed it on something focusable keeps the focus there;
    // one on a blank area would drop it to <body>.
    else {
      window.setTimeout(() => {
        if (document.activeElement === document.body) pill?.focus();
      }, 0);
    }
  };

  const layout = filterBarLayout(rootWidth);
  // An editor opened from the folded menu is anchored to that pill; once the
  // row unfolds or folds again its anchor is gone, so it closes rather than
  // reopening by itself at the next fold.
  const [foldedSeen, setFoldedSeen] = React.useState(layout.optionsFolded);
  if (foldedSeen !== layout.optionsFolded) {
    setFoldedSeen(layout.optionsFolded);
    setOpenOption(null);
  }
  // That close skips the editor's own close path, so the draft it held is
  // settled here: committed, or kept and marked refused.
  const foldSettled = React.useRef(layout.optionsFolded);
  React.useEffect(() => {
    if (foldSettled.current === layout.optionsFolded) return;
    foldSettled.current = layout.optionsFolded;
    projection.commit();
  });
  // Folded (W05 §10.3): the pill group is one `Options` pill whose menu lists
  // every option. With "Keep options expanded" on the grid holds them, so
  // there is nothing to fold.
  const folded = layout.optionsFolded && !expanded;
  // A pill past the group's edge scrolls into view when it opens (from More, or by Tab).
  React.useEffect(() => {
    if (openKey === null || folded) return;
    rootRef.current
      ?.querySelector<HTMLElement>(`[data-testid="option-pill-${openKey}"]`)
      ?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [openKey, folded, rootRef]);
  // Project's editor, controlled by the row in both forms so More can open it too.
  const projectControlled = {
    opened: openKey === 'project',
    onOpenedChange: (next: boolean) => (next ? openPill('project') : closePill('project', false)),
  };
  const setPillRef = (key: OptionKey, el: HTMLButtonElement | null) => {
    pillRefs.current.set(key, el);
  };
  const setFoldedPillRef = (el: HTMLButtonElement | null) => {
    foldedPillRef.current = el;
  };

  return {
    suggestionContext,
    problem,
    capMs,
    limitHelp,
    pills,
    pillOf,
    canRun,
    filterField,
    raise,
    shown,
    refusedRun,
    noticeId,
    handleSortChange,
    handleSortBlur,
    handleOptionBlur,
    sortDropProps,
    sortDropStyle,
    runNow,
    onExplain,
    onCopyAs,
    openKey,
    openPill,
    closePill,
    projection,
    projectControlled,
    setPillRef,
    setFoldedPillRef,
    layout,
    folded,
  };
}
