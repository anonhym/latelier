import React from 'react';
import { ActionIcon, Button, Menu, Switch, Tooltip, UnstyledButton } from '@mantine/core';
import { themeVars } from '../../../theme/themeVars';
import { I } from '../../../icons';
import type { Stage, StageOp } from '@shared/types';
import { copyToClipboard } from '../../../utils/clipboard';
import { formatShortcut } from '../../../commands/shortcutLabel';
import { isMacRenderer } from '../../../utils/platform';
import { useShellSyntaxField } from '../useShellSyntaxField';
import {
  KNOWN_STAGE_OPS,
  OP_COLOR,
  STAGE_OP_INFO,
  formatBody,
  isKnownOp,
  isWriteStage,
  stageSummary,
  validateStageBody,
} from './pipeline';
import type { SuggestionContext } from '../../../features/fieldSuggestions/types';
import { ScriptEditor } from '../../../components/LazyScriptEditor';
import { checkCrossConnectionPaste } from '../crossPaste';
import { PasteWarningStrip } from '../PasteWarningStrip';
import { stageBodyCompletionSource, type StageShapeInput } from '../../../components/scriptEditor/stageBodyCompletions';
import {
  brightenBadgeForDark,
  findOperatorDocs,
} from '../../../features/fieldSuggestions/operators';
import { OperatorDocPanel } from '../../../features/fieldSuggestions/OperatorDocPanel';
import { OperatorTooltip } from '../../../features/fieldSuggestions/OperatorTooltip';
import {
  OPERATOR_PANEL_SIZE,
  placeFloatingPanel,
} from '../../../features/fieldSuggestions/placement';

interface AccordionProps {
  stages: Stage[];
  /** The selected card, which the preview shows; null for the Output row. */
  activeId: number | null;
  /** The expanded cards. With `multiOpen` off this is the selected card alone. */
  openIds: ReadonlySet<number>;
  /** Several cards may be expanded at once. */
  multiOpen: boolean;
  onToggleMultiOpen: () => void;
  collection: string;
  sourceCount: number | null;
  outputCount: number | null;
  /** True when a stage was edited since the last full run. */
  outputStale: boolean;
  stageCounts: Record<number, number>;
  staleStageIds: ReadonlySet<number>;
  previewLoading: ReadonlySet<number>;
  darkMode: boolean;
  suggestionContext: SuggestionContext | null;
  /** The tab and Connection a stage body's paste is judged against; absent where there is no tab to warn on. */
  pasteTarget?: { tabId: string; connectionId: string };
  /** Each stage's up-to-date preview sample; a stage edited since its preview is absent. */
  freshPreviews?: Readonly<Record<number, unknown[]>>;
  onAdd: (op: StageOp | string, afterIndex?: number) => void;
  /** Clicking a card's header: selects it, or deselects it when it is already selected. */
  onToggleActive: (id: number) => void;
  /** ↑↓ and the Output row: selects a stage, or null for the whole pipeline. */
  onSelect: (id: number | null) => void;
  onToggleEnabled: (id: number) => void;
  onChangeOp: (id: number, op: StageOp | string) => void;
  onBodyChange: (id: number, body: string) => void;
  onMoveUp: (index: number) => void;
  onMoveDown: (index: number) => void;
  onReorder: (fromIndex: number, toIndex: number) => void;
  onRemove: (id: number) => void;
  onDuplicate: (id: number) => void;
  onRunToStage: (id: number) => void;
}

/** The empty pipeline's starter chips (A01 §9.5); each adds its default body. */
const STARTER_OPS: readonly StageOp[] = ['$match', '$group', '$sort', '$project', '$lookup', '$unwind'];

function opColor(op: string, dark: boolean) {
  return brightenBadgeForDark(
    OP_COLOR[op] ?? { bg: 'rgba(100,100,100,0.15)', text: '#888' },
    dark,
  );
}

const NO_PREVIEWS: Readonly<Record<number, unknown[]>> = {};

function fmt(n: number): string {
  return n.toLocaleString('en-US');
}

// ─── StageOpPicker ──────────────────────────────────────────────────────────

/**
 * Searchable operator picker shared by the add-stage pill and the stage-row
 * op control (T2.1). Owns its own open/search/keyboard-nav state; the caller
 * only supplies the trigger (render prop) and the `onPick` callback.
 */
interface StageOpPickerProps {
  onPick: (op: StageOp | string) => void;
  renderTrigger: (open: boolean, toggle: () => void) => React.ReactNode;
  /** Horizontal anchor for the dropdown relative to the trigger. */
  align?: 'center' | 'left';
}

function StageOpPicker({ onPick, renderTrigger, align = 'center' }: StageOpPickerProps) {
  const T = themeVars;
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState('');
  const [focusIdx, setFocusIdx] = React.useState(0);
  const [customMode, setCustomMode] = React.useState(false);
  const [customName, setCustomName] = React.useState('');
  const inputRef = React.useRef<HTMLInputElement>(null);
  const customInputRef = React.useRef<HTMLInputElement>(null);
  const dropdownRef = React.useRef<HTMLDivElement>(null);
  const [panelPos, setPanelPos] = React.useState<{ top: number; left: number } | null>(null);
  const close = () => {
    setOpen(false);
    setQuery('');
    setCustomMode(false);
    setCustomName('');
  };

  const toggle = () => {
    if (open) close();
    else setOpen(true);
  };

  const q = query.trim().toLowerCase();
  const filtered = KNOWN_STAGE_OPS.filter((op) => {
    if (!q) return true;
    const info = STAGE_OP_INFO[op];
    const name = op.toLowerCase();
    // Let bare typing ("sort") match a `$`-prefixed op ("$sort").
    const nameMatch = name.includes(q) || (!q.startsWith('$') && name.slice(1).startsWith(q));
    return nameMatch || (info?.desc.toLowerCase().includes(q) ?? false);
  });

  React.useEffect(() => {
    if (open && !customMode) {
      const t = setTimeout(() => inputRef.current?.focus(), 30);
      return () => clearTimeout(t);
    }
  }, [open, customMode]);

  React.useEffect(() => {
    if (customMode) {
      const t = setTimeout(() => customInputRef.current?.focus(), 30);
      return () => clearTimeout(t);
    }
  }, [customMode]);

  // Clamp focus to the filtered list length at render time so keyboard
  // navigation never points past the last visible row after the search
  // narrows the list.
  const focusEffective = Math.min(focusIdx, Math.max(0, filtered.length - 1));

  // Measure the dropdown rect once open and compute the side-panel position.
  React.useEffect(() => {
    if (!open || customMode || filtered.length === 0) return;
    const box = dropdownRef.current?.getBoundingClientRect();
    if (!box) return;
    const p = placeFloatingPanel(
      { top: box.top, left: box.left, width: box.width, height: box.height },
      OPERATOR_PANEL_SIZE,
      'right',
    );
    setPanelPos((prev) =>
      prev && prev.top === p.top && prev.left === p.left
        ? prev
        : { top: p.top, left: p.left },
    );
  }, [open, customMode, filtered.length]);

  const focusedOp = filtered[focusEffective];
  const focusedDoc = focusedOp ? findOperatorDocs(focusedOp, 'stage') : null;

  const pick = (op: StageOp | string) => {
    onPick(op);
    close();
  };

  // Strip every leading `$` before re-adding exactly one, so `$$foo` (or
  // `$$$`) normalizes the same as `foo` does — a single leading `$`, or
  // empty if that's all the input was.
  const cleanCustomName = customName.trim().replace(/^\$+/, '');

  const submitCustom = () => {
    if (!cleanCustomName) return;
    pick(`$${cleanCustomName}`);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setFocusIdx(Math.min(filtered.length - 1, focusEffective + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setFocusIdx(Math.max(0, focusEffective - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const op = filtered[focusEffective];
      if (op) pick(op);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  };

  const onCustomKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      submitCustom();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setCustomMode(false);
    }
  };

  return (
    <div style={{ position: 'relative', display: 'inline-block' }}>
      {renderTrigger(open, toggle)}
      {open && (
        <div
          ref={dropdownRef}
          style={{
            position: 'absolute',
            top: '100%',
            ...(align === 'center'
              ? { left: '50%', transform: 'translateX(-50%)' }
              : { left: 0 }),
            zIndex: 200,
            background: T.surface,
            border: `1px solid ${T.border}`,
            borderRadius: T.r,
            boxShadow: T.shadowLg,
            width: 300,
            marginTop: 4,
            overflow: 'hidden',
          }}
        >
          {!customMode && (
            <>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: T.gapSm,
                  padding: '8px 10px',
                  borderBottom: `1px solid ${T.border}`,
                }}
              >
                <span style={{ color: T.textGhost, display: 'flex' }}>{I.search}</span>
                <input
                  ref={inputRef}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={onKeyDown}
                  placeholder="Search stages…"
                  aria-label="Search stages"
                  style={{
                    flex: 1,
                    background: 'none',
                    border: 'none',
                    outline: 'none',
                    fontSize: T.fsSm,
                    color: T.text,
                  }}
                />
              </div>
              <div role="listbox" tabIndex={0} style={{ maxHeight: 280, overflowY: 'auto' }}>
                {filtered.length === 0 && (
                  <div style={{ padding: '10px', fontSize: T.fsXs, color: T.textMuted, textAlign: 'center' }}>
                    No stages match “{query}”
                  </div>
                )}
                {filtered.map((op, idx) => {
                  const info = STAGE_OP_INFO[op];
                  const c = OP_COLOR[op] ?? { bg: 'rgba(100,100,100,0.15)', text: '#888' };
                  const active = idx === focusEffective;
                  return (
                    <div
                      key={op}
                      role="option"
                      aria-selected={active}
                      tabIndex={-1}
                      onMouseEnter={() => setFocusIdx(idx)}
                      onClick={() => pick(op)}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: themeVars.gapSm,
                        padding: '8px 12px',
                        cursor: 'pointer',
                        background: active ? T.accentSoft : 'transparent',
                      }}
                    >
                      <span
                        style={{
                          fontFamily: 'JetBrains Mono, monospace',
                          fontSize: T.fsSm,
                          fontWeight: 600,
                          padding: '2px 6px',
                          borderRadius: T.rx,
                          background: c.bg,
                          color: c.text,
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {op}
                      </span>
                      <span style={{ fontSize: T.fsSm, color: T.textMuted }}>{info?.desc ?? ''}</span>
                    </div>
                  );
                })}
              </div>
              <div style={{ borderTop: `1px solid ${T.border}` }}>
                <UnstyledButton
                  onClick={() => setCustomMode(true)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: T.gapSm,
                    width: '100%',
                    padding: '8px 12px',
                    fontSize: T.fsSm,
                    color: T.textMuted,
                  }}
                >
                  {I.plus} Other / custom stage…
                </UnstyledButton>
              </div>
            </>
          )}
          {customMode && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: T.gapSm, padding: 10 }}>
              <div style={{ fontSize: T.fsXs, color: T.textMuted }}>
                Custom stage operator (e.g. <code>myStage</code>)
              </div>
              <div style={{ display: 'flex', gap: themeVars.gapXs }}>
                <input
                  ref={customInputRef}
                  value={customName}
                  onChange={(e) => setCustomName(e.target.value)}
                  onKeyDown={onCustomKeyDown}
                  placeholder="myStage"
                  aria-label="Custom stage operator"
                  style={{
                    flex: 1,
                    background: T.bg,
                    border: `1px solid ${T.border}`,
                    borderRadius: T.rs,
                    outline: 'none',
                    fontSize: T.fsSm,
                    color: T.text,
                    padding: '4px 8px',
                  }}
                />
                <Button
                  variant="light"
                  size="compact-xs"
                  fz={T.fsXs}
                  onClick={submitCustom}
                  aria-label="Add custom stage"
                  disabled={!cleanCustomName}
                >
                  Add
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
      {open && !customMode && panelPos && focusedDoc?.description && (
        <div
          // A positioning box, nothing more: the note, its label and the id
          // `aria-describedby` points at all live on OperatorDocPanel's own
          // root. `presentation` says that honestly and is not inherited, so
          // the note and its link stay exposed. The mousedown is swallowed so
          // it never reaches an outer click-outside listener — without it,
          // clicking the panel's "Learn more" link closes the picker first.
          role="presentation"
          onMouseDown={(e) => e.stopPropagation()}
          style={{
            position: 'fixed',
            top: panelPos.top,
            left: panelPos.left,
            zIndex: 201,
          }}
        >
          <OperatorDocPanel op={focusedDoc} variant="side" />
        </div>
      )}
      {open && (
        <div
          // A click-catcher, not a control. `role="button"` here would have
          // announced a full-screen button to every screen-reader user and,
          // because `button` is on jsx-a11y's tabbable list, traded S6848 for
          // S6852 unless it also took a tab stop covering the whole viewport.
          // `aria-hidden` is the truth: Escape from the search input is the
          // keyboard path, so nothing is lost by hiding a mouse-only overlay.
          aria-hidden="true"
          style={{ position: 'fixed', inset: 0, zIndex: 199 }}
          onClick={(e) => {
            e.stopPropagation();
            close();
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              if (e.key === ' ') e.preventDefault();
              e.stopPropagation();
              close();
            }
          }}
        />
      )}
    </div>
  );
}

// ─── AddStagePill ──────────────────────────────────────────────────────────

const AddStagePill = React.memo(function AddStagePill({
  afterIndex,
  onAdd,
}: {
  /** The stage the new one follows, -1 for the front; absent: the end. */
  afterIndex?: number;
  onAdd: (op: StageOp | string, afterIndex?: number) => void;
}) {
  const T = themeVars;
  return (
    <div style={{ display: 'flex', justifyContent: 'center', padding: '6px 0' }}>
      <StageOpPicker
        onPick={(op) => onAdd(op, afterIndex)}
        align="center"
        renderTrigger={(_open, toggle) => (
          <Button
            variant="default"
            size="compact-xs"
            radius="xl"
            c={T.textMuted}
            onClick={toggle}
            leftSection={I.plus}
            style={{ borderStyle: 'dashed' }}
          >
            Add stage
          </Button>
        )}
      />
    </div>
  );
});

// ─── Stage row ────────────────────────────────────────────────────────────

/**
 * What a card can ask of the accordion, by stage id. One object for the life of
 * the accordion, so typing in one card's body does not render the others (#310).
 */
interface StageRowActions {
  toggleActive: (id: number) => void;
  /** ↑↓ on the summary button move the selection. */
  summaryKeyDown: (e: React.KeyboardEvent, id: number) => void;
  toggleEnabled: (id: number) => void;
  changeOp: (id: number, op: StageOp | string) => void;
  changeBody: (id: number, body: string) => void;
  moveUp: (id: number) => void;
  moveDown: (id: number) => void;
  remove: (id: number) => void;
  duplicate: (id: number) => void;
  runToStage: (id: number) => void;
  gripDragStart: (id: number) => void;
  gripDragEnd: () => void;
  rowDragOver: (id: number) => void;
  rowDrop: (id: number) => void;
  /** The pipeline around a stage, for the fields that reach it. Read when a completion asks. */
  shapeInput: (id: number) => StageShapeInput;
}

interface StageRowProps {
  stage: Stage;
  index: number;
  total: number;
  /** The selected card, which the preview shows. */
  active: boolean;
  /** The card's editor is showing. */
  expanded: boolean;
  darkMode: boolean;
  count: number | undefined;
  stale: boolean;
  previewLoading: boolean;
  suggestionContext: SuggestionContext | null;
  pasteTarget?: { tabId: string; connectionId: string };
  dragging: boolean;
  dragOver: boolean;
  actions: StageRowActions;
}

const StageRow = React.memo(function StageRow({
  stage,
  index,
  total,
  active,
  expanded,
  darkMode,
  count,
  stale,
  previewLoading,
  suggestionContext,
  pasteTarget,
  dragging,
  dragOver,
  actions,
}: StageRowProps) {
  const T = themeVars;
  const onToggleActive = () => actions.toggleActive(stage.id);
  const onBodyChange = (body: string) => actions.changeBody(stage.id, body);
  const onRunToStage = () => actions.runToStage(stage.id);
  const c = opColor(stage.op, darkMode);
  const [localBody, setLocalBody] = React.useState(stage.body);
  const [bodyErr, setBodyErr] = React.useState<string | null>(null);
  const dirtyRef = React.useRef(false);
  // The body this row last sent up, to tell a rewrite from its own echo.
  const sentBodyRef = React.useRef(stage.body);
  const idleTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  // Read via getter closures (mirrors ScriptEditor's own `getCollections`
  // ref pattern) so the completion source stays fresh across an in-place op
  // change or connection swap without rebuilding the CodeMirror view.
  const suggestionContextRef = React.useRef(suggestionContext);
  React.useEffect(() => {
    suggestionContextRef.current = suggestionContext;
  }, [suggestionContext]);
  const stageOpRef = React.useRef(stage.op);
  React.useEffect(() => {
    stageOpRef.current = stage.op;
  }, [stage.op]);
  // A factory, not the built source itself: `ScriptEditor` calls this once
  // inside its own mount effect (mirroring where it builds `mongoCompletions`
  // from `getCollections`/`getFieldContext`) — reading `*Ref.current` can
  // only happen in an effect/event handler, never synchronously in render.
  const buildCompletionSource = () =>
    stageBodyCompletionSource({
      getContext: () => suggestionContextRef.current,
      getStageOp: () => stageOpRef.current,
      getStageShape: () => actions.shapeInput(stage.id),
    });

  // Sync external updates. Mid-edit (cleared on blur, see `onEditorBlur`
  // below) only a body this row did not send counts: Format on run rewrites it
  // while the editor still has focus, and the blur must not put the old text back.
  React.useEffect(() => {
    if (!dirtyRef.current || stage.body !== sentBodyRef.current) {
      setLocalBody(stage.body);
    }
  }, [stage.body]);

  React.useEffect(() => {
    return () => {
      if (idleTimer.current) clearTimeout(idleTimer.current);
    };
  }, []);

  // Takes an explicit `body` (rather than closing over `localBody`) so the
  // debounced call in `onChange` below validates the text that was actually
  // typed, not whatever `localBody` was at the time the timer was scheduled
  // (a `setTimeout` closure keeps referencing the function it captured at
  // schedule time even after `localBody` state has since moved on).
  const validate = React.useCallback(
    (body: string) => {
      const err = validateStageBody({ ...stage, body });
      setBodyErr(err);
    },
    [stage],
  );

  // X14 §4 — the conversion point, in the box the user typed in. Shell Syntax
  // becomes Canonical EJSON on blur, so `stage.body` (and everything reading it:
  // Run, Explain, the per-stage preview, a saved pipeline) never holds a dialect
  // the main process's `ejsonParse` would refuse. The seam's `commit` writes the
  // repair back into both the local draft and the parent, same as the old
  // `repairOnCommit` glue did; `validate` then judges the text the repair
  // produced, not the pre-repair state a patch has not landed yet.
  const bodyField = useShellSyntaxField({
    value: localBody,
    commit: (repaired) => {
      setLocalBody(repaired);
      onBodyChange(repaired);
    },
  });

  const onChange = (val: string) => {
    setLocalBody(val);
    dirtyRef.current = true;
    sentBodyRef.current = val;
    if (idleTimer.current) clearTimeout(idleTimer.current);
    idleTimer.current = setTimeout(() => {
      validate(val);
    }, 400);
    onBodyChange(val);
  };

  const onEditorBlur = () => {
    dirtyRef.current = false;
    if (idleTimer.current) clearTimeout(idleTimer.current);
    const { text } = bodyField.commitNow();
    validate(text);
  };

  // Format commits the pretty-printed text, not the repaired text, so it takes
  // `repairNow` — repair only, no auto-commit — rather than `onBlur`/`commitNow`.
  // Without the repair `formatBody`'s `JSON.parse` fails on Shell Syntax and
  // returns the body untouched — a button that now passes validation and then
  // does nothing.
  const onFormat = () => {
    const err = validateStageBody({ ...stage, body: localBody });
    if (err) return;
    const { text } = bodyField.repairNow();
    const pretty = formatBody(text);
    setLocalBody(pretty);
    onBodyChange(pretty);
  };

  const onCopy = () => {
    void copyToClipboard(localBody, 'Stage copied to the clipboard.');
  };

  const summary = React.useMemo(() => stageSummary({ ...stage, body: localBody }), [stage, localBody]);
  const writeWarn = isWriteStage(stage.op) && stage.enabled;

  return (
    <div
      data-testid={`stage-row-${stage.id}`}
      onDragOver={(e) => {
        e.preventDefault();
        actions.rowDragOver(stage.id);
      }}
      onDrop={(e) => {
        e.preventDefault();
        actions.rowDrop(stage.id);
      }}
      style={{
        border: `1px solid ${dragOver ? T.accent : active ? T.accentBorder : T.border}`,
        borderRadius: T.r,
        background: T.surface,
        boxShadow: dragOver
          ? `inset 0 1px 0 0 ${T.accentBorder}`
          : active
          ? `0 0 0 1px ${T.accentBorder}`
          : 'none',
        overflow: 'hidden',
        opacity: (stage.enabled ? 1 : 0.5) * (dragging ? 0.6 : 1),
      }}
    >
      {writeWarn && (
        <div
          role="alert"
          style={{
            padding: '4px 10px',
            fontSize: T.fsXs,
            color: T.red,
            background: 'rgba(180,60,60,0.08)',
            borderBottom: `1px solid ${T.border}`,
          }}
        >
          ⚠ This stage writes to MongoDB. Runs outside Explain will modify data.
        </div>
      )}
      <div
        // `group`, deliberately not `button` — see the same choice on
        // JsonView's DocCard for the full reasoning. Short version: `button`
        // is "children presentational" and this row holds the op picker, the
        // ON/OFF switch and the move / duplicate / delete buttons, which such
        // a role may not contain. `group` is not children presentational, so
        // they stay exposed, and it still satisfies S6848 — that rule wants a
        // role, not specifically an interactive one.
        //
        // The keyboard path is the summary-text button below, which is a leaf.
        role="group"
        aria-label={`Stage ${index + 1}${stage.op ? `: ${stage.op}` : ''}`}
        onClick={onToggleActive}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: T.gapSm,
          // A collapsed card is this one row, so a long pipeline reads as a list.
          height: 32,
          boxSizing: 'border-box',
          padding: '0 10px',
          cursor: 'pointer',
          background: active ? T.accentSoft : 'transparent',
        }}
      >
        <span
          // Mouse-only by nature: HTML5 drag has no keyboard equivalent, and
          // the Move up / Move down buttons in this same row are the keyboard
          // path. So it is hidden from assistive tech rather than dressed up
          // as a button — an `aria-label` on a span with no role is ignored
          // anyway. The click handler exists only to stop a stray click on the
          // handle bubbling to the header row and toggling the stage.
          aria-hidden="true"
          data-testid={`stage-drag-handle-${stage.id}`}
          draggable
          onClick={(e) => e.stopPropagation()}
          title="Drag to reorder"
          onDragStart={(e) => {
            // Firefox refuses to initiate an HTML5 drag unless dataTransfer
            // has data set during `dragstart`; the value itself is unused.
            e.dataTransfer?.setData('text/plain', '');
            actions.gripDragStart(stage.id);
          }}
          onDragEnd={actions.gripDragEnd}
          style={{ color: T.textGhost, display: 'flex', cursor: 'grab' }}
        >
          {I.drag}
        </span>
        <span
          style={{ fontSize: T.fsXs, color: T.textGhost, width: 14, textAlign: 'center', flexShrink: 0 }}
        >
          {index + 1}
        </span>
        <StageOpPicker
          onPick={(op) => actions.changeOp(stage.id, op)}
          align="left"
          renderTrigger={(_open, toggle) => (
            <OperatorTooltip name={stage.op} prefClass="stage" placement="right">
              <UnstyledButton
                onClick={(e) => {
                  e.stopPropagation();
                  toggle();
                }}
                aria-label={`Change operator for stage ${index + 1} (currently ${stage.op})`}
                style={{
                  fontFamily: 'JetBrains Mono, monospace',
                  fontSize: T.fsSm,
                  fontWeight: 700,
                  padding: '2px 7px',
                  borderRadius: T.rx,
                  background: c.bg,
                  color: c.text,
                  flexShrink: 0,
                }}
              >
                {stage.op}
              </UnstyledButton>
            </OperatorTooltip>
          )}
        />
        {!isKnownOp(stage.op) && (
          <span
            title="Unknown operator — server will decide"
            style={{
              fontSize: T.fsXs,
              color: T.warn,
              background: 'rgba(200,160,0,0.1)',
              padding: '1px 5px',
              borderRadius: T.rx,
            }}
          >
            Unknown op
          </span>
        )}
        {/* The accessible leaf for expand/collapse (S6852 — see the row div's
            comment above): only the summary text becomes a real <button>,
            same shape as the sortable column header in TableView.tsx. */}
        <UnstyledButton
          type="button"
          data-stage-summary={stage.id}
          aria-expanded={expanded}
          onKeyDown={(e) => actions.summaryKeyDown(e, stage.id)}
          onClick={(e) => {
            e.stopPropagation();
            onToggleActive();
          }}
          style={{
            font: 'inherit',
            fontSize: T.fsSm,
            color: bodyErr ? T.red : T.textMuted,
            flex: 1,
            minWidth: 0,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {bodyErr ? '(invalid)' : summary}
        </UnstyledButton>
        {/* Collapsed, the count sits in the row; expanded, it is the card's footer. */}
        {typeof count === 'number' && !expanded && (
          <span
            style={{
              fontSize: T.fsXs,
              color: T.textGhost,
              background: T.surfaceRaised,
              border: `1px solid ${T.border}`,
              borderRadius: T.rx,
              padding: '1px 5px',
              flexShrink: 0,
              fontVariantNumeric: 'tabular-nums',
            }}
            title={stale ? 'Stale (edited since last run)' : undefined}
          >
            {fmt(count)}
            {stale ? ' ⚠' : ''}
          </span>
        )}
        <div style={{ display: 'flex', gap: themeVars.gapXs, alignItems: 'center' }}>
          <Tooltip label={stage.enabled ? 'Disable' : 'Enable'} withArrow>
            <Button
              variant={stage.enabled ? 'light' : 'default'}
              size="compact-xs"
              h={18}
              px={5}
              fz={T.fsXs}
              fw={700}
              c={stage.enabled ? undefined : T.textGhost}
              onClick={(e) => {
                e.stopPropagation();
                actions.toggleEnabled(stage.id);
              }}
              aria-label={stage.enabled ? 'Disable stage' : 'Enable stage'}
            >
              {stage.enabled ? 'ON' : 'OFF'}
            </Button>
          </Tooltip>
          {/* Portaled, so the card's `overflow: hidden` cannot clip it. React
              events still bubble through a portal to the header, so the
              dropdown stops its own clicks and Escape before they reach the
              header's select toggle. */}
          <Menu position="bottom-end" shadow="md">
            <Menu.Target>
              <ActionIcon
                variant="subtle"
                color="gray"
                size="sm"
                onClick={(e) => e.stopPropagation()}
                aria-label={`Actions for stage ${index + 1}`}
              >
                {I.more}
              </ActionIcon>
            </Menu.Target>
            <Menu.Dropdown
              onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => {
                if (e.key === 'Escape') e.stopPropagation();
              }}
            >
              <Menu.Item leftSection={I.chevU} onClick={() => actions.moveUp(stage.id)} disabled={index === 0}>
                Move up
              </Menu.Item>
              <Menu.Item leftSection={I.chevD} onClick={() => actions.moveDown(stage.id)} disabled={index === total - 1}>
                Move down
              </Menu.Item>
              <Menu.Item leftSection={I.copy} onClick={() => actions.duplicate(stage.id)}>
                Duplicate
              </Menu.Item>
              <Menu.Item leftSection={I.trash} onClick={() => actions.remove(stage.id)}>
                Delete
              </Menu.Item>
            </Menu.Dropdown>
          </Menu>
          <span style={{ display: 'flex', color: T.textGhost }}>
            {expanded ? I.chevU : I.chevD}
          </span>
        </div>
      </div>

      {expanded && (
        // One fixed height in every state (`.stage-body` in index.css), so an
        // error line or a run elsewhere never moves the cards below this one.
        <div className="stage-body" style={{ boxSizing: 'border-box', borderTop: `1px solid ${T.border}` }}>
          <div style={{ flex: 1, minWidth: 0, padding: 10, display: 'flex', flexDirection: 'column' }}>
            <div
              style={{
                border: `1px solid ${bodyErr ? T.red : T.border}`,
                borderRadius: T.rs,
                overflow: 'hidden',
              }}
            >
              <ScriptEditor
                value={localBody}
                onChange={onChange}
                onBlur={onEditorBlur}
                onRunAlt={previewLoading ? undefined : onRunToStage}
                onPaste={
                  pasteTarget
                    ? (text) => checkCrossConnectionPaste({ ...pasteTarget, surface: `stage:${stage.id}` }, text)
                    : undefined
                }
                completionSource={buildCompletionSource}
                connectionId={suggestionContext?.connectionId}
                dbName={suggestionContext?.dbName}
                height={240}
                testId={`stage-body-editor-${stage.id}`}
                ariaLabel={`Body of stage ${stage.op}`}
              />
            </div>
            {/* Reserved so an error cannot move the buttons below it; the full
                text is one hover away. */}
            <div
              role={bodyErr ? 'alert' : undefined}
              title={bodyErr ?? undefined}
              style={{
                height: 16,
                marginTop: 2,
                flexShrink: 0,
                fontSize: T.fsXs,
                lineHeight: '16px',
                color: T.red,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {bodyErr}
            </div>
            <div style={{ display: 'flex', gap: themeVars.gapXs, marginTop: 4 }}>
              <Tooltip label="Copy body" withArrow>
                <Button variant="default" size="compact-xs" c={T.textMuted} onClick={onCopy}>
                  Copy
                </Button>
              </Tooltip>
              <Tooltip label="Pretty-print" withArrow>
                <Button variant="default" size="compact-xs" c={T.textMuted} onClick={onFormat}>
                  Format
                </Button>
              </Tooltip>
              <Tooltip label={`Run up to this stage (${formatShortcut('⇧⌘↵', isMacRenderer())})`} withArrow>
                <Button
                  variant="light"
                  size="compact-xs"
                  onClick={onRunToStage}
                  disabled={previewLoading}
                >
                  Run to here
                </Button>
              </Tooltip>
              <div style={{ flex: 1 }} />
            </div>
          </div>
        </div>
      )}
      {expanded && pasteTarget && (
        <PasteWarningStrip
          tabId={pasteTarget.tabId}
          connectionId={pasteTarget.connectionId}
          surfaces={[`stage:${stage.id}`]}
        />
      )}
      {expanded && typeof count === 'number' && (
        <div
          title={stale ? 'Stale (edited since last run)' : undefined}
          style={{
            padding: '4px 10px',
            borderTop: `1px solid ${T.border}`,
            fontSize: T.fsXs,
            color: T.textMuted,
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          → {fmt(count)} documents{stale ? ' ⚠' : ''}
        </div>
      )}
    </div>
  );
});

// ─── Accordion ────────────────────────────────────────────────────────────

export function StageAccordion(props: AccordionProps) {
  const T = themeVars;
  const {
    stages,
    activeId,
    openIds,
    multiOpen,
    onToggleMultiOpen,
    collection,
    sourceCount,
    outputCount,
    outputStale,
    stageCounts,
    staleStageIds,
    previewLoading,
    darkMode,
    suggestionContext,
    pasteTarget,
    freshPreviews = NO_PREVIEWS,
    onAdd,
    onToggleActive,
    onSelect,
    onToggleEnabled,
    onChangeOp,
    onBodyChange,
    onMoveUp,
    onMoveDown,
    onReorder,
    onRemove,
    onDuplicate,
    onRunToStage,
  } = props;

  const rootRef = React.useRef<HTMLDivElement>(null);
  const prevIdsRef = React.useRef<number[]>(stages.map((s) => s.id));

  // Keep keyboard focus anchored when a stage appears or disappears: the
  // button that held it (a picker option, the stage's own delete item) is
  // gone, and focus would otherwise drop to <body>. Only a single add or a
  // single removal moves focus, and only when focus is already lost or inside
  // the accordion, so loading a pipeline or an edit elsewhere never steals it.
  React.useLayoutEffect(() => {
    const prev = prevIdsRef.current;
    const ids = stages.map((s) => s.id);
    prevIdsRef.current = ids;
    const added = ids.filter((id) => !prev.includes(id));
    const removed = prev.filter((id) => !ids.includes(id));
    const root = rootRef.current;
    if (!root || added.length + removed.length !== 1) return;
    const focused = document.activeElement;
    if (focused && focused !== document.body && !root.contains(focused)) return;
    const summary = (id: number | undefined) =>
      id === undefined ? null : root.querySelector<HTMLElement>(`[data-stage-summary="${id}"]`);
    if (added.length === 1) {
      summary(added[0])?.focus();
      return;
    }
    const at = prev.indexOf(removed[0]);
    (
      summary(ids[at]) ??
      summary(ids[at - 1]) ??
      root.querySelector<HTMLElement>('[data-add-stage-tail] button')
    )?.focus();
  }, [stages]);

  // ↑↓ walk the cards and the Output row, selecting as they go. Every card's
  // summary button is rendered whether or not it is selected, so focus can
  // move at once.
  const onSelectionKey = (e: React.KeyboardEvent, current: number | null) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const order: Array<number | null> = [...stages.map((s) => s.id), null];
    const next = order[order.indexOf(current) + (e.key === 'ArrowDown' ? 1 : -1)];
    if (next === undefined) return;
    onSelect(next);
    rootRef.current
      ?.querySelector<HTMLElement>(next === null ? '[data-output-row]' : `[data-stage-summary="${next}"]`)
      ?.focus();
  };

  const [dragStageId, setDragStageId] = React.useState<number | null>(null);
  const [dragOverStageId, setDragOverStageId] = React.useState<number | null>(null);

  const handleDrop = (targetId: number) => {
    if (dragStageId == null || dragStageId === targetId) {
      setDragStageId(null);
      setDragOverStageId(null);
      return;
    }
    const from = stages.findIndex((s) => s.id === dragStageId);
    const to = stages.findIndex((s) => s.id === targetId);
    if (from !== -1 && to !== -1) {
      onReorder(from, to);
    }
    setDragStageId(null);
    setDragOverStageId(null);
  };

  // Everything the cards call, as of the last commit.
  const currentActions: StageRowActions & { add: AccordionProps['onAdd'] } = {
    add: onAdd,
    toggleActive: onToggleActive,
    summaryKeyDown: onSelectionKey,
    toggleEnabled: onToggleEnabled,
    changeOp: onChangeOp,
    changeBody: onBodyChange,
    moveUp: (id) => onMoveUp(stages.findIndex((s) => s.id === id)),
    moveDown: (id) => onMoveDown(stages.findIndex((s) => s.id === id)),
    remove: onRemove,
    duplicate: onDuplicate,
    runToStage: onRunToStage,
    gripDragStart: setDragStageId,
    gripDragEnd: () => {
      setDragStageId(null);
      setDragOverStageId(null);
    },
    rowDragOver: setDragOverStageId,
    rowDrop: handleDrop,
    shapeInput: (id) => {
      const index = stages.findIndex((s) => s.id === id);
      return {
        stages,
        index,
        // The previous enabled stage's preview names the fields that reach this one.
        previewDocs: freshPreviews[stages.slice(0, index).findLast((s) => s.enabled)?.id ?? -1],
      };
    },
  };
  const latest = React.useRef(currentActions);
  React.useLayoutEffect(() => {
    latest.current = currentActions;
  });
  const actions = React.useMemo<typeof currentActions>(
    () => ({
      add: (op, afterIndex) => latest.current.add(op, afterIndex),
      toggleActive: (id) => latest.current.toggleActive(id),
      summaryKeyDown: (e, id) => latest.current.summaryKeyDown(e, id),
      toggleEnabled: (id) => latest.current.toggleEnabled(id),
      changeOp: (id, op) => latest.current.changeOp(id, op),
      changeBody: (id, body) => latest.current.changeBody(id, body),
      moveUp: (id) => latest.current.moveUp(id),
      moveDown: (id) => latest.current.moveDown(id),
      remove: (id) => latest.current.remove(id),
      duplicate: (id) => latest.current.duplicate(id),
      runToStage: (id) => latest.current.runToStage(id),
      gripDragStart: (id) => latest.current.gripDragStart(id),
      gripDragEnd: () => latest.current.gripDragEnd(),
      rowDragOver: (id) => latest.current.rowDragOver(id),
      rowDrop: (id) => latest.current.rowDrop(id),
      shapeInput: (id) => latest.current.shapeInput(id),
    }),
    [],
  );

  const outputSelected = activeId === null;

  return (
    <div ref={rootRef} className="stage-list" style={{ flex: 1, overflowY: 'auto', padding: '14px 16px' }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: T.gapSm,
          marginBottom: 8,
          padding: '7px 12px',
          background: T.surfaceRaised,
          border: `1px solid ${T.border}`,
          borderRadius: T.rs,
        }}
      >
        <span style={{ color: T.textMuted, display: 'flex' }}>{I.db}</span>
        <span style={{ fontSize: T.fsSm, color: T.textMuted }}>{collection || '(source)'}</span>
        {sourceCount !== null && (
          <span style={{ fontSize: T.fsXs, color: T.textMuted }}>{fmt(sourceCount)} documents</span>
        )}
        <Switch
          size="xs"
          label="Several stages open"
          checked={multiOpen}
          onChange={onToggleMultiOpen}
          styles={{ root: { marginLeft: 'auto' }, label: { fontSize: T.fsXs, color: T.textMuted } }}
        />
      </div>

      {stages.map((stage, idx) => (
        <div key={stage.id}>
          <AddStagePill afterIndex={idx - 1} onAdd={actions.add} />
          <StageRow
            stage={stage}
            index={idx}
            total={stages.length}
            active={activeId === stage.id}
            expanded={openIds.has(stage.id)}
            darkMode={darkMode}
            count={stageCounts[stage.id]}
            stale={staleStageIds.has(stage.id)}
            previewLoading={previewLoading.has(stage.id)}
            suggestionContext={suggestionContext}
            pasteTarget={pasteTarget}
            dragging={dragStageId === stage.id}
            dragOver={dragOverStageId === stage.id && dragStageId !== stage.id}
            actions={actions}
          />
        </div>
      ))}

      {stages.length === 0 ? (
        <StarterChips onAdd={(op) => onAdd(op)} />
      ) : (
        <div data-add-stage-tail>
          <AddStagePill onAdd={actions.add} />
        </div>
      )}

      <UnstyledButton
        type="button"
        data-output-row
        aria-pressed={outputSelected}
        onClick={() => onSelect(null)}
        onKeyDown={(e) => onSelectionKey(e, null)}
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: T.gapSm,
          width: '100%',
          boxSizing: 'border-box',
          marginTop: 4,
          padding: '7px 12px',
          font: 'inherit',
          background: outputSelected ? T.accentSoft : T.surfaceRaised,
          border: `1px solid ${outputSelected ? T.accentBorder : T.border}`,
          borderRadius: T.rs,
        }}
      >
        <span style={{ color: outputSelected ? T.accentInk : T.textMuted, display: 'flex' }}>{I.arrowR}</span>
        <span style={{ fontSize: T.fsSm, color: outputSelected ? T.accentInk : T.text, fontWeight: 600 }}>Output</span>
        {outputCount !== null && (
          <span
            title={outputStale ? 'Stale (edited since last run)' : undefined}
            style={{ fontSize: T.fsXs, color: outputSelected ? T.accentInk : T.textMuted, fontVariantNumeric: 'tabular-nums' }}
          >
            {fmt(outputCount)} documents{outputStale ? ' ⚠' : ''}
          </span>
        )}
      </UnstyledButton>
    </div>
  );
}

// ─── Empty pipeline ───────────────────────────────────────────────────────

/**
 * What an empty pipeline shows under the source chip: the six stages most
 * pipelines start with, and the full picker behind `All stages…`. The
 * `data-add-stage-tail` marker is where focus lands when the last stage goes.
 */
function StarterChips({ onAdd }: { onAdd: (op: StageOp | string) => void }) {
  const T = themeVars;
  return (
    <div data-add-stage-tail style={{ padding: '10px 0' }}>
      <div style={{ fontSize: T.fsSm, color: T.textMuted, marginBottom: 8 }}>Add a first stage</div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: themeVars.gapXs }}>
        {STARTER_OPS.map((op) => (
          <Button
            key={op}
            variant="default"
            size="compact-xs"
            radius="xl"
            onClick={() => onAdd(op)}
            style={{ fontFamily: 'JetBrains Mono, monospace' }}
          >
            {op}
          </Button>
        ))}
        <StageOpPicker
          onPick={onAdd}
          align="left"
          renderTrigger={(_open, toggle) => (
            <Button variant="subtle" size="compact-xs" radius="xl" c={T.textMuted} onClick={toggle}>
              All stages…
            </Button>
          )}
        />
      </div>
    </div>
  );
}
