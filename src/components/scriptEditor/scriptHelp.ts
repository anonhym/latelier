import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import { forEachDiagnostic, linter, lintGutter, nextDiagnostic, previousDiagnostic } from '@codemirror/lint';
import { StateEffect, StateField, type EditorState, type Extension, type Transaction } from '@codemirror/state';
import { EditorView, hoverTooltip, keymap, showTooltip, type Command, type Tooltip, type TooltipView } from '@codemirror/view';
import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { OperatorDocPanel } from '../../features/fieldSuggestions/OperatorDocPanel';
import type { OperatorDef } from '../../features/fieldSuggestions/operators';
import { DarkCtx } from '../../ThemeContext';
import { argumentAt, type CallArgument } from './callChain';
import { hoverTarget } from './hoverTarget';
import { checkScript } from './scriptCheck';

/**
 * What helps while writing a whole script (W19 §5, §6): problems marked as you
 * pause, the signature of the call you are in, and help on hover. For the
 * Script tab only; the other editors hold an object, not a script.
 */

/** Long enough that a word being typed is not marked as a mistake. */
const CHECK_DELAY_MS = 500;
const PARSE_BUDGET_MS = 50;

const treeAt = (state: EditorState, pos: number) =>
  ensureSyntaxTree(state, pos, PARSE_BUDGET_MS) ?? syntaxTree(state);

// ── Parameter hint ──────────────────────────────────────────────────────────

interface Hint {
  /** Where the call's parenthesis opens, which tells one call from another. */
  call: number;
  pos: number;
  name: string;
  params: readonly string[];
  active: number;
}

const showHint = StateEffect.define<boolean>();

const hintField = StateField.define<Hint | null>({
  create: () => null,
  update(hint, tr) {
    const asked = tr.effects.find((e) => e.is(showHint));
    if (asked?.value === false) return null;
    const opening = asked !== undefined || typedInto(tr);
    if (!opening && (hint === null || (!tr.docChanged && tr.selection === undefined))) return hint;
    const next = hintAt(tr.state);
    // Left that call: the one around the caret now was not asked about.
    if (!opening && next?.call !== tr.changes.mapPos(hint!.call)) return null;
    return next;
  },
  provide: (field) => showTooltip.from(field, (hint) => hint && hintTooltip(hint)),
});

/** Whether the user just typed `(` or `,`; the editor may have added the closing `)` itself. */
function typedInto(tr: Transaction): boolean {
  if (!tr.isUserEvent('input.type')) return false;
  let typed = '';
  tr.changes.iterChanges((_fromA, _toA, _fromB, _toB, inserted) => {
    typed += inserted.toString();
  });
  return typed === '(' || typed === '()' || typed === ',';
}

function hintAt(state: EditorState): Hint | null {
  const pos = state.selection.main.head;
  const read = (from: number, to: number): string => state.sliceDoc(from, to);
  const argument = argumentAt(treeAt(state, pos).resolveInner(pos, -1), pos, read);
  if (argument === null || argument.signature.params.length === 0) return null;
  const call = argument.argList.from;
  // Beside the call while it is on this line, else beside the line being written.
  return { call, pos: Math.max(call, state.doc.lineAt(pos).from), active: activeParam(argument), ...argument.signature };
}

/** A `...rest` parameter takes every argument from its place on. */
function activeParam({ index, signature: { params } }: CallArgument): number {
  return params.at(-1)?.startsWith('...') ? Math.min(index, params.length - 1) : index;
}

const hintTooltip = (hint: Hint): Tooltip => ({ pos: hint.pos, above: true, create: hintView });

/** The same function each time, so the tooltip is updated in place as the caret moves. */
function hintView(view: EditorView): TooltipView {
  const dom = statusBox('cm-script-hint');
  const write = (state: EditorState): void => {
    const hint = state.field(hintField);
    if (hint === null) return;
    const parts = hint.params.flatMap((param, i): (string | Node)[] => {
      const part = document.createElement(i === hint.active ? 'strong' : 'span');
      part.textContent = param;
      return i === 0 ? [part] : [', ', part];
    });
    dom.replaceChildren(`${hint.name}(`, ...parts, ')');
  };
  // Written once it is in the page: a screen reader announces a change to a status, not its arrival.
  return { dom, mount: () => write(view.state), update: (u) => write(u.state) };
}

function statusBox(className: string): HTMLElement {
  const dom = document.createElement('div');
  dom.className = className;
  dom.setAttribute('role', 'status');
  return dom;
}

const openHint: Command = (view) => {
  if (hintAt(view.state) === null) return false;
  view.dispatch({ effects: showHint.of(true) });
  return true;
};

// ── Markers ─────────────────────────────────────────────────────────────────

interface MarkerText {
  pos: number;
  text: string;
}

const showMarker = StateEffect.define<MarkerText | null>();

/** The message of the marker `F8` moved to, until the caret moves on. */
const markerField = StateField.define<MarkerText | null>({
  create: () => null,
  update(shown, tr) {
    const asked = tr.effects.find((e) => e.is(showMarker));
    if (asked !== undefined) return asked.value;
    return tr.docChanged || tr.selection !== undefined ? null : shown;
  },
  provide: (field) =>
    showTooltip.from(field, (marker) => marker && { pos: marker.pos, above: true, create: () => markerView(marker.text) }),
});

function markerView(text: string): TooltipView {
  const dom = statusBox('cm-script-marker');
  return { dom, mount: () => dom.replaceChildren(text) };
}

/** Move to a marker and show its message, so no message needs a pointer to be read. */
const stepWith =
  (move: Command): Command =>
  (view) => {
    // False when the only marker is already selected; its message is still worth showing.
    const moved = move(view);
    const { from, to } = view.state.selection.main;
    const messages: string[] = [];
    forEachDiagnostic(view.state, (d, markFrom, markTo) => {
      if (markFrom === from && markTo === to) messages.push(d.message);
    });
    if (messages.length === 0) return moved;
    view.dispatch({ effects: showMarker.of({ pos: from, text: messages.join('\n') }) });
    return true;
  };

// ── Hover ───────────────────────────────────────────────────────────────────

const hover = hoverTooltip((view, pos, side) => {
  const target = hoverTarget(treeAt(view.state, pos), view.state.doc.toString(), pos, side < 0 ? -1 : 1);
  if (target === null) return null;
  return {
    pos: target.from,
    end: target.to,
    above: true,
    create: ({ state }) =>
      target.kind === 'operator'
        ? operatorView(target.op, state.facet(EditorView.darkTheme))
        : nameView(target.title, target.summary),
  };
});

function nameView(title: string, summary: string): TooltipView {
  const dom = document.createElement('div');
  dom.className = 'cm-script-name';
  dom.setAttribute('role', 'tooltip');
  const code = document.createElement('code');
  code.textContent = title;
  const text = document.createElement('div');
  text.textContent = summary;
  dom.append(code, text);
  return { dom };
}

/** The panel the query builder and the stage editor show for the same operator. */
function operatorView(op: OperatorDef, dark: boolean): TooltipView {
  const dom = document.createElement('div');
  dom.className = 'cm-script-operator';
  const root = createRoot(dom);
  // At once, so the editor places the tooltip by its real size.
  flushSync(() =>
    root.render(createElement(DarkCtx.Provider, { value: dark }, createElement(OperatorDocPanel, { op, variant: 'tooltip' }))),
  );
  // Later, because the editor may drop it while React is rendering.
  return { dom, destroy: () => setTimeout(() => root.unmount()) };
}

// ── Together ────────────────────────────────────────────────────────────────

/** Whether Escape has something here to close, so a dialog around the editor must not take it. */
export function isScriptHelpOpen(state: EditorState): boolean {
  return Boolean(state.field(hintField, false)) || Boolean(state.field(markerField, false));
}

const closeHelp: Command = (view) => {
  if (!isScriptHelpOpen(view.state)) return false;
  view.dispatch({ effects: [showHint.of(false), showMarker.of(null)] });
  return true;
};

const boxTheme = {
  border: '1px solid var(--atelier-border-med)',
  borderRadius: '6px',
  background: 'var(--atelier-surface)',
  color: 'var(--atelier-text)',
  boxShadow: 'var(--atelier-shadow)',
};

const theme = EditorView.theme({
  '.cm-tooltip.cm-script-hint, .cm-tooltip.cm-script-marker, .cm-tooltip.cm-tooltip-hover': {
    ...boxTheme,
    fontSize: 'var(--atelier-fs-sm)',
    maxWidth: '480px',
  },
  '.cm-script-hint, .cm-script-marker, .cm-script-name': { padding: '4px 8px' },
  '.cm-script-hint, .cm-script-name code': { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' },
  '.cm-script-hint': { color: 'var(--atelier-text-muted)' },
  '.cm-script-hint strong': { color: 'var(--atelier-text)' },
  '.cm-script-marker': { whiteSpace: 'pre-wrap' },
  // The operator panel brings its own frame.
  '.cm-tooltip.cm-tooltip-hover:has(.cm-script-operator)': {
    border: 'none',
    background: 'none',
    boxShadow: 'none',
    maxWidth: 'none',
  },
});

export function scriptHelp(): Extension {
  return [
    linter((view) => checkScript(view.state.doc.toString()), { delay: CHECK_DELAY_MS }),
    lintGutter(),
    hintField,
    markerField,
    hover,
    keymap.of([
      { key: 'Escape', run: closeHelp, stopPropagation: true },
      { key: 'Mod-Shift-Space', run: openHint },
      { key: 'F8', run: stepWith(nextDiagnostic), shift: stepWith(previousDiagnostic) },
    ]),
    theme,
  ];
}
