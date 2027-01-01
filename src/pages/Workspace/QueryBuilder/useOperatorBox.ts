import React from 'react';
import { operatorPicks } from '../../../state/builderPrefs';
import { rankByPicks } from '../../../features/fieldSuggestions/operatorGroups';
import { useSuggestions } from '../../../features/fieldSuggestions/useSuggestions';
import { fieldOperatorSource } from '../../../features/fieldSuggestions/sources';
import { operatorDisplay, resolveOperatorSymbol } from '../../../features/fieldSuggestions/operators';
import type { FieldSource, OperatorSuggestion, SuggestionContext } from '../../../features/fieldSuggestions/types';
import type { CondNode } from '../filterTree';

/** The operator list, most picked first within each class (W04 §11). */
const rankedOperatorSource: FieldSource = (ctx) =>
  rankByPicks(fieldOperatorSource(ctx) as OperatorSuggestion[], operatorPicks());

/** The operator box of a condition row: its draft, its suggestion list and how a draft is committed. */
export function useOperatorBox(
  node: CondNode,
  suggestionContext: SuggestionContext | null,
  changeOp: (op: string) => void,
) {
  const opCloseTimer = React.useRef<number | undefined>(undefined);
  React.useEffect(() => () => window.clearTimeout(opCloseTimer.current), []);

  const opInputRef = React.useRef<HTMLInputElement>(null);
  const [opPopoverOpen, setOpPopoverOpen] = React.useState(false);
  const opSuggestionCtx = React.useMemo<SuggestionContext | null>(
    () => (suggestionContext ? { ...suggestionContext, operatorContext: 'matchKey' } : null),
    [suggestionContext],
  );
  // The op box is a draft until it's finished: typing writes here, not
  // to `node.op`, so a half-typed operator never reaches `printFilter` and
  // never turns on the "not applied" banner or the red border mid-keystroke.
  // `null` means "no draft" (nothing typed since the last commit); the box
  // then shows the committed `node.op`.
  const [opDraft, setOpDraft] = React.useState<string | null>(null);
  const opValue = opDraft ?? operatorDisplay(node.op);
  // The suggestion list ranks on the operator's name, not its symbol: a bare
  // symbol ranks nothing, and focusing a `>=` box should still open the list.
  const opToken = opDraft ?? node.op;
  const { items: opSuggestionItems } = useSuggestions(
    opPopoverOpen ? opSuggestionCtx : null,
    opToken,
    { fieldSources: [rankedOperatorSource] },
  );

  // ADR 0004's scope note — a typed symbol becomes its operator on blur, never
  // per keystroke: `>` is a prefix of `>=`, so a keystroke map would convert
  // `>` before the user reaches the `=`. Blur is also X14's commit point for
  // Shell Syntax, so the builder and the Filter Bar settle at the same moment.
  //
  // The box shows the symbol afterwards (`operatorDisplay`). `node.op` still holds a
  // real operator and `printFilter` / `isCompilableOp` are untouched.
  //
  // The popover guard below is defence rather than a live fix: the ranker
  // currently returns zero rows while the box holds a bare symbol, so there is
  // no row to click and no clobber to have. It costs three lines and it is the
  // only thing standing between a future ranking change and a wrong operator.
  const symbolResolvedByPopover = React.useRef(false);
  // Commits the draft (if any) to `node.op` — the point the banner/border can
  // finally turn on, since `patch` is what feeds `printFilter`. A suggestion
  // pick already patched directly (`onSelect` in `CondRow`) and cleared the draft,
  // so the popover guard here just means "nothing left to commit".
  // Escape sets this ref (not just state) because the keydown handler blurs
  // the input in the same tick — the blur listener runs against the
  // still-stale `opDraft` closure before React re-renders, so a state-only
  // revert would race and re-commit the very draft it just discarded.
  const opDraftRevertedRef = React.useRef(false);
  const commitOpDraft = () => {
    if (opDraftRevertedRef.current) {
      opDraftRevertedRef.current = false;
      return;
    }
    if (symbolResolvedByPopover.current) {
      symbolResolvedByPopover.current = false;
      return;
    }
    if (opDraft === null) return;
    const resolved = resolveOperatorSymbol(opDraft);
    changeOp(resolved ?? opDraft);
    setOpDraft(null);
  };
  // Escape is the box's own cancel — it discards the draft and falls back to
  // the last-committed op, the same "undo the in-progress edit" contract
  // Shell Syntax's fields already give the user.
  const revertOpDraft = () => {
    opDraftRevertedRef.current = true;
    setOpDraft(null);
  };

  /**
   * Enter is the other way a person finishes typing an operator, and blur
   * alone missed it: `>` then Enter left `>` in the box and the row
   * unprintable, on the one keystroke that reads as "done".
   *
   * Three keys deliberately excluded:
   *
   * - An Enter the popover already consumed. It `preventDefault`s when an
   *   arrowed-into row is picked, and its listener is native and bound to
   *   this input, so it runs before React's root-delegated handler and
   *   `defaultPrevented` is already true here. Without the check, arrowing to
   *   `$in` over a typed `>` would land `$gt`.
   * - ⌘/Ctrl+Enter, which the Documents view's tab-wide handler runs the
   *   query on (`PanelBody`). Resolving
   *   first would show `$gt` in the box while the run still used the
   *   last-committed filter — the state has not re-rendered. Leaving it alone
   *   keeps the row visibly unfinished, which is the truth.
   */
  const handleOpKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      // Consumed: the Inspector around the builder closes on an Escape nobody took.
      e.preventDefault();
      revertOpDraft();
      opInputRef.current?.blur();
      return;
    }
    if (e.key !== 'Enter' || e.metaKey || e.ctrlKey || e.defaultPrevented) return;
    commitOpDraft();
  };

  return {
    opInputRef,
    opCloseTimer,
    opPopoverOpen,
    setOpPopoverOpen,
    opValue,
    opToken,
    opSuggestionItems,
    setOpDraft,
    symbolResolvedByPopover,
    commitOpDraft,
    handleOpKeyDown,
  };
}
