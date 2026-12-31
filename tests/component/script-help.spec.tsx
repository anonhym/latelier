import { useState } from 'react';
import { beforeAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { completionStatus, startCompletion } from '@codemirror/autocomplete';
import { EditorView } from '@codemirror/view';
import type { ScriptTab as ScriptTabModel, ScriptTabState } from '@shared/types';
import { act, fireEvent, render, screen, waitFor } from '../helpers/render';
import { installAtelierMock, uninstallAtelierMock } from '../helpers/atelierMock';
import { ScriptEditor } from '../../src/components/ScriptEditor';
import { ScriptTab } from '../../src/pages/Workspace/ScriptTab';
import { atCaret } from '../helpers/caret';
import { loadScriptEditor } from '../helpers/loadScriptEditor';

// W19 §5, §6: the markers, the parameter hint and the Escape order, in the Script tab.

const run = vi.fn(async () => ({ valueJson: '1', printBuffer: '', durationMs: 1 }));

beforeEach(() => {
  // jsdom has no layout; the editor measures the text beside a tooltip.
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  run.mockClear();
  installAtelierMock({ script: { run, cancel: async () => undefined } });
});
afterEach(uninstallAtelierMock);

function Tab({ source }: { source: string }) {
  const [tab, setTab] = useState<ScriptTabModel>({
    id: 't1', kind: 'script', connectionId: 'c1', dbName: '', collection: '', position: 0, isActive: true,
    openedAt: '2026-01-01T00:00:00.000Z', pinned: false,
    state: { title: 'S', source, maxTimeMs: 60_000, resultPanelHeight: 240 },
  } as ScriptTabModel);
  const onPatch = (patch: Partial<ScriptTabState>) => setTab((t) => ({ ...t, state: { ...t.state, ...patch } }));
  return <ScriptTab tab={tab} onPatch={onPatch} />;
}

const viewOf = (testId = 'script-editor'): EditorView =>
  EditorView.findFromDOM(screen.getByTestId(testId).querySelector<HTMLElement>('.cm-editor')!)!;

/** `|` in `marked`, when there is one, is where the caret starts. */
function open(marked: string): EditorView {
  const { source, pos } = marked.includes('|') ? atCaret(marked) : { source: marked, pos: 0 };
  render(<Tab source={source} />);
  const view = viewOf();
  act(() => view.dispatch({ selection: { anchor: pos } }));
  return view;
}

/** Type through the editor's own input path, so closing brackets are added as for a user. */
function type(view: EditorView, text: string): void {
  act(() => {
    for (const char of text) {
      const { from, to } = view.state.selection.main;
      const insert = () => view.state.update({ changes: { from, to, insert: char }, selection: { anchor: from + 1 }, userEvent: 'input.type' });
      const handled = view.state.facet(EditorView.inputHandler).some((handler) => handler(view, from, to, char, insert));
      if (!handled) view.dispatch(insert());
    }
  });
}

const press = (view: EditorView, key: string, init: object = {}) => fireEvent.keyDown(view.contentDOM, { key, ...init });
const marks = (view: EditorView): (string | null)[] =>
  [...view.dom.querySelectorAll('.cm-lintRange')].map((el) => el.textContent);
const hint = (view: EditorView) => view.dom.querySelector('.cm-script-hint');
const active = (view: EditorView) => hint(view)?.querySelector('strong')?.textContent;
const move = (view: EditorView, anchor: number) => act(() => view.dispatch({ selection: { anchor } }));

beforeAll(loadScriptEditor);

describe('markers', () => {
  it('appear after a pause and clear once fixed', async () => {
    const view = open('db.c.fnd()');
    expect(marks(view)).toEqual([]);
    await waitFor(() => expect(marks(view)).toEqual(['fnd']), { timeout: 3000 });
    expect(view.dom.querySelector('.cm-lint-marker-error')).not.toBeNull();
    act(() => view.dispatch({ changes: { from: 5, to: 8, insert: 'find' } }));
    await waitFor(() => expect(marks(view)).toEqual([]), { timeout: 3000 });
  });

  it('never stop a run', async () => {
    const view = open('db.c.fnd()');
    await waitFor(() => expect(marks(view)).toEqual(['fnd']), { timeout: 3000 });
    fireEvent.click(screen.getByTestId('script-run-btn'));
    await waitFor(() => expect(run).toHaveBeenCalledTimes(1));
  });

  it('F8 steps through them and says what is wrong; Escape closes the message', async () => {
    const view = open('|db.c.fnd();\ndb.c.find().limitt(1)');
    await waitFor(() => expect(marks(view)).toEqual(['fnd', 'limitt']), { timeout: 3000 });
    const message = () => view.dom.querySelector('.cm-script-marker[role="status"]')?.textContent;

    press(view, 'F8');
    expect(message()).toBe('a collection has no method "fnd". Did you mean find?');
    expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe('fnd');
    press(view, 'F8');
    expect(message()).toBe('a cursor has no method "limitt". Did you mean limit?');
    press(view, 'F8', { shiftKey: true });
    expect(message()).toContain('"fnd"');

    press(view, 'Escape');
    expect(message()).toBeUndefined();
    press(view, 'F8');
    move(view, 0);
    expect(message()).toBeUndefined();
  });

  it('F8 on the only marker shows its message again', async () => {
    const view = open('db.c.fnd()');
    await waitFor(() => expect(marks(view)).toEqual(['fnd']), { timeout: 3000 });
    press(view, 'F8');
    press(view, 'Escape');
    press(view, 'F8');
    expect(view.dom.querySelector('.cm-script-marker')).not.toBeNull();
  });
});

describe('parameter hint', () => {
  it('opens on ( and follows the argument', () => {
    const view = open('db.c.updateOne|');
    type(view, '(');
    expect(view.state.doc.toString()).toBe('db.c.updateOne()');
    expect(hint(view)?.textContent).toBe('updateOne(filter, update, options?)');
    expect(hint(view)?.getAttribute('role')).toBe('status');
    expect(active(view)).toBe('filter');
    type(view, '{},');
    expect(active(view)).toBe('update');
    type(view, '{},');
    expect(active(view)).toBe('options?');
    move(view, 'db.c.updateOne({'.length);
    expect(active(view)).toBe('filter');
  });

  it('opens on a comma in a call already there', () => {
    const view = open('db.c.updateOne({}|)');
    expect(hint(view)).toBeNull();
    type(view, ',');
    expect(active(view)).toBe('update');
  });

  it('closes on ), on Escape and when the caret leaves the call', () => {
    const view = open('ObjectId(); db.c.find|');
    type(view, '(');
    type(view, ')');
    expect(hint(view)).toBeNull();

    move(view, view.state.doc.length - 1);
    press(view, ' ', { code: 'Space', keyCode: 32, ctrlKey: true, shiftKey: true });
    expect(active(view)).toBe('filter?');
    press(view, 'Escape');
    expect(hint(view)).toBeNull();

    press(view, ' ', { code: 'Space', keyCode: 32, ctrlKey: true, shiftKey: true });
    expect(hint(view)).not.toBeNull();
    // Into another call, which nobody asked about.
    move(view, 'ObjectId('.length);
    expect(hint(view)).toBeNull();
  });

  it('a rest parameter stays current, and an extra argument has none', () => {
    const view = open('print(1, 2|); db.c.drop(a, b)');
    type(view, ',');
    expect(active(view)).toBe('...values');
    move(view, view.state.doc.length - 1);
    press(view, ' ', { code: 'Space', keyCode: 32, ctrlKey: true, shiftKey: true });
    expect(hint(view)?.textContent).toBe('drop(options?)');
    expect(active(view)).toBeUndefined();
  });

  it('says nothing for a call it does not know, or one that takes nothing', () => {
    const view = open('mine|');
    type(view, '(');
    expect(hint(view)).toBeNull();
    act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'db.c.getIndexes' }, selection: { anchor: 15 } }));
    type(view, '(');
    expect(hint(view)).toBeNull();
  });
});

describe('Escape', () => {
  it('closes the completion list, then the hint, and keeps a dialog open until both are gone', async () => {
    const view = open('db.c.find|');
    type(view, '(');
    act(() => {
      startCompletion(view);
    });
    await waitFor(() => expect(completionStatus(view.state)).toBe('active'));
    const kept = () => view.contentDOM.getAttribute('data-mantine-stop-propagation');

    press(view, 'Escape');
    expect(completionStatus(view.state)).toBeNull();
    expect(hint(view)).not.toBeNull();
    expect(kept()).toBe('true');
    press(view, 'Escape');
    expect(hint(view)).toBeNull();
    expect(kept()).toBeNull();
  });

  it('that closes a hint does not reach what is around the editor', async () => {
    const onKeyDown = vi.fn();
    render(
      <div onKeyDown={onKeyDown}>
        <ScriptEditor value="db.c.find" onChange={() => {}} testId="alone" scriptHelp />
      </div>,
    );
    const view = viewOf('alone');
    move(view, 9);
    type(view, '(');
    // Typing also looks for completions, and Escape would stop that first.
    await waitFor(() => expect(completionStatus(view.state)).toBeNull());
    press(view, 'Escape');
    expect(hint(view)).toBeNull();
    expect(onKeyDown).not.toHaveBeenCalled();
    press(view, 'Escape');
    expect(onKeyDown).toHaveBeenCalledTimes(1);
  });
});

describe('the other editors', () => {
  it('get no marker, hint or gutter: they hold an object, not a script', async () => {
    render(<ScriptEditor value="{ db.c.fnd" onChange={() => {}} testId="body" />);
    const view = viewOf('body');
    move(view, view.state.doc.length);
    type(view, '(');
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(marks(view)).toEqual([]);
    expect(hint(view)).toBeNull();
    expect(view.dom.querySelector('.cm-gutter-lint')).toBeNull();
    expect(isF8Handled(view)).toBe(false);
  });
});

const isF8Handled = (view: EditorView): boolean => !press(view, 'F8');
