import { test, expect, type Page } from '@playwright/test';
import {
  baseConnInput,
  startMemoryServer,
  stopAllMemoryServers,
  withApp,
} from '../helpers/e2eApp';
import { WorkspacePage } from './pages';
import { seedActiveConnection } from './helpers/uiSeed';
import { expectConsoleClean, expectStatusDot } from './helpers/uiAsserts';

test.afterAll(stopAllMemoryServers);

/** Rest the pointer on `text` in the script. Plain names have no element of their own to hover. */
async function hoverInScript(win: Page, text: string): Promise<void> {
  const box = await win.locator('[data-testid="script-editor"] .cm-content').evaluate((content, wanted) => {
    const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const at = node.textContent!.indexOf(wanted);
      if (at === -1) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + wanted.length);
      const { x, y, width, height } = range.getBoundingClientRect();
      return { x: x + width / 2, y: y + height / 2 };
    }
    throw new Error(`not in the script: ${wanted}`);
  }, text);
  await win.mouse.move(box.x + 3, box.y);
  await win.mouse.move(box.x, box.y);
}

/**
 * X03 — Script editor (UI-driven). The existing `script-run-cancel.e2e.ts`
 * IPC test exercises `script.run` directly. This spec drives the CodeMirror
 * editor + Run button + result panel through the UI.
 *
 * The editor is a CodeMirror 6 contenteditable surface marked with
 * `data-testid="script-editor"` (`ScriptTab.tsx:278`); we focus the
 * `.cm-content` child and use `keyboard.type` since `.fill()` doesn't work
 * on CM's contenteditable.
 */
test('script editor ui: type 1 + 2, run, result panel shows 3', async () => {
  const { host, port } = await startMemoryServer();

  await withApp(async (app) => {
    const win = await app.firstWindow();
    await win.waitForLoadState('domcontentloaded');

    await expectConsoleClean(win, async () => {
      await seedActiveConnection(win, {
        ...baseConnInput(host, port),
        name: 'Script Target',
      });
      await expectStatusDot(win, 'Script Target', 'connected');

      const ws = new WorkspacePage(win);

      // Open a Script tab from the tab strip's `+ ▾` menu.
      await ws.openNewScript();

      // CodeMirror's editable content lives inside `[data-testid] .cm-content`.
      const cmContent = win.locator('[data-testid="script-editor"] .cm-content');
      await expect(cmContent).toBeVisible({ timeout: 5000 });
      await cmContent.click();
      await win.keyboard.type('1 + 2');

      // Run via the toolbar button. Scoped by data-testid because the
      // QueryBar in collection tabs has a similarly-named "Run" button.
      await win.locator('[data-testid="script-run-btn"]').click();

      // Result panel renders `3` after the run completes.
      await expect(win.getByText('3', { exact: true }).first()).toBeVisible({ timeout: 10000 });
    });
  });
});

/**
 * W12 §8: a script that looks destructive is confirmed before it runs, and a
 * closed script tab comes back with its source (W01 §14.8).
 */
test('script editor ui: deleteMany({}) is confirmed before it runs; a closed script tab reopens with its source', async () => {
  const { host, port } = await startMemoryServer();

  await withApp(async (app) => {
    const win = await app.firstWindow();
    await win.waitForLoadState('domcontentloaded');

    await expectConsoleClean(win, async () => {
      await seedActiveConnection(win, {
        ...baseConnInput(host, port),
        name: 'Guard Target',
      });
      await expectStatusDot(win, 'Guard Target', 'connected');

      const ws = new WorkspacePage(win);
      await ws.openNewScript();

      // The output panel is there from the first render, before any run.
      await expect(win.getByText(/Output appears here/)).toBeVisible({ timeout: 5000 });

      const cmContent = win.locator('[data-testid="script-editor"] .cm-content');
      await cmContent.click();
      const source = 'db.getCollection("orders").deleteMany({})';
      await win.keyboard.type(source);

      // Run: the confirmation names the Connection, and Cancel runs nothing.
      await win.locator('[data-testid="script-run-btn"]').click();
      const dialog = win.getByRole('dialog');
      await expect(dialog).toContainText('deleteMany({}) on Guard Target');
      await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      await expect(dialog).toBeHidden();
      await expect(win.getByText(/Output appears here/)).toBeVisible();

      // Run anyway runs it.
      await win.locator('[data-testid="script-run-btn"]').click();
      await win.getByRole('button', { name: 'Run anyway' }).click();
      await expect(win.getByText(/Output appears here/)).toBeHidden({ timeout: 10000 });

      // Close the tab, then reopen it: the source is still there.
      await ws.closeTab('Script 1');
      await expect(win.locator('[data-testid="script-editor"]')).toHaveCount(0);
      await win.keyboard.press('ControlOrMeta+Shift+T');
      await expect(win.locator('[data-testid="script-editor"] .cm-content')).toContainText(
        'deleteMany({})',
        { timeout: 5000 },
      );
    });
  });
});

/**
 * W01 §14.14 — closing a script tab that holds source offers an Undo toast,
 * and Undo brings the tab back with that source.
 */
test('script editor ui: the close toast Undo reopens the script tab with its source', async () => {
  const { host, port } = await startMemoryServer();

  await withApp(async (app) => {
    const win = await app.firstWindow();
    await win.waitForLoadState('domcontentloaded');

    await expectConsoleClean(win, async () => {
      await seedActiveConnection(win, {
        ...baseConnInput(host, port),
        name: 'Undo Target',
      });
      await expectStatusDot(win, 'Undo Target', 'connected');

      const ws = new WorkspacePage(win);
      await ws.openNewScript();
      await win.locator('[data-testid="script-editor"] .cm-content').click();
      await win.keyboard.type('1 + 41');

      await ws.closeTab('Script 1');
      await expect(win.locator('[data-testid="script-editor"]')).toHaveCount(0);
      await win.getByRole('button', { name: 'Undo', exact: true }).click();
      await expect(win.locator('[data-testid="script-editor"] .cm-content')).toContainText('1 + 41', {
        timeout: 5000,
      });
    });
  });
});

/**
 * W19: a script pasted from mongosh runs as it is, and a misspelled method is
 * marked before anything runs.
 */
test('script editor ui: a mongosh script with no await runs, with its projection', async () => {
  const { host, port } = await startMemoryServer();

  await withApp(async (app) => {
    const win = await app.firstWindow();
    await win.waitForLoadState('domcontentloaded');

    await expectConsoleClean(win, async () => {
      await seedActiveConnection(win, { ...baseConnInput(host, port), name: 'Mongosh Target' });
      await expectStatusDot(win, 'Mongosh Target', 'connected');
      const ws = new WorkspacePage(win);
      await ws.openNewScript();

      const source = [
        'db.people.insertMany([{ name: "Ada", role: "admin" }, { name: "Bob", role: "guest" }]);',
        'const ada = db.people.findOne({ name: "Ada" });',
        'if (ada.role !== "admin") throw new Error("read " + ada.role);',
        'db.people.find({}, { name: 1, _id: 0 }).sort({ name: 1 })',
      ].join('\n');
      await win.locator('[data-testid="script-editor"] .cm-content').click();
      await win.keyboard.insertText(source);
      await win.locator('[data-testid="script-run-btn"]').click();
      await win.getByText('Table', { exact: true }).first().click({ timeout: 10000 });

      await expect(win.getByTestId('table-header-name')).toBeVisible();
      await expect(win.getByTestId('table-header-role')).toHaveCount(0);
      await expect(win.getByRole('gridcell', { name: /^Ada/ })).toBeVisible();
      await expect(win.locator('[data-testid="script-editor"] .cm-lintRange')).toHaveCount(0);
    });
  });
});

test('script editor ui: a misspelled method is marked before the run; hints and hover explain the real one', async () => {
  const { host, port } = await startMemoryServer();

  await withApp(async (app) => {
    const win = await app.firstWindow();
    await win.waitForLoadState('domcontentloaded');

    await expectConsoleClean(win, async () => {
      await seedActiveConnection(win, { ...baseConnInput(host, port), name: 'Help Target' });
      await expectStatusDot(win, 'Help Target', 'connected');
      const ws = new WorkspacePage(win);
      await ws.openNewScript();

      const editor = win.locator('[data-testid="script-editor"]');
      await editor.locator('.cm-content').click();
      await win.keyboard.insertText('db.people.fnd()');
      await expect(editor.locator('.cm-lintRange')).toHaveText('fnd', { timeout: 5000 });
      await win.keyboard.press('F8');
      await expect(editor.locator('.cm-script-marker')).toHaveText(
        'a collection has no method "fnd". Did you mean find?',
      );

      // Typed, as a user would: the hint opens and follows the argument.
      await win.keyboard.press('ControlOrMeta+a');
      await win.keyboard.type('db.people.updateOne({},');
      await expect(editor.locator('.cm-script-hint')).toHaveText('updateOne(filter, update, options?)');
      await expect(editor.locator('.cm-script-hint strong')).toHaveText('update');
      await win.keyboard.press('ControlOrMeta+Shift+Space');
      await expect(editor.locator('.cm-script-hint')).toBeVisible();
      await win.keyboard.type(' { $set');
      await win.keyboard.press('Escape');
      await win.keyboard.press('Escape');
      await expect(editor.locator('.cm-script-hint')).toHaveCount(0);
      await win.keyboard.type(': { a: 1 }');
      await expect(editor.locator('.cm-lintRange')).toHaveCount(0);

      await hoverInScript(win, 'updateOne');
      await expect(editor.locator('.cm-script-name')).toContainText('Update the first matching document.');
      await hoverInScript(win, '$set');
      await expect(editor.getByLabel('Documentation for $set')).toContainText('update operator');
    });
  });
});
