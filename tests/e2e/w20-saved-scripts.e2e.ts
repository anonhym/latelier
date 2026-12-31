import fs from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { baseConnInput, freshUserData, startMemoryServer, stopAllMemoryServers, withAppOnUserData } from '../helpers/e2eApp';
import { ConnectionSwitcherPage, WorkspacePage } from './pages';
import { seedActiveConnectionWithDocs } from './helpers/uiSeed';
import { expectConsoleClean, expectStatusDot } from './helpers/uiAsserts';

test.afterAll(stopAllMemoryServers);

const CONN = 'Script Library';
const SOURCE = 'db.orders.countDocuments({})';

const editorText = (win: Page) => win.getByTestId('script-editor').locator('.cm-content');
const timeout = (win: Page) => win.locator('input[aria-haspopup="listbox"][readonly]');
const listButton = (win: Page) => win.getByRole('button', { name: 'Saved scripts', exact: true });

/**
 * W20 — a script saved on a Connection outlives its tab and the app: the tab is
 * closed before the relaunch, so only the Saved Script can bring the text back.
 */
test('a saved script comes back from the list after its tab is closed and the app relaunched, and runs', async () => {
  const { host, port } = await startMemoryServer();
  const userDataDir = freshUserData();
  try {
    await withAppOnUserData(userDataDir, async (app) => {
      const win = await app.firstWindow();
      await win.waitForLoadState('domcontentloaded');
      await expectConsoleClean(win, async () => {
        await seedActiveConnectionWithDocs(
          win,
          { ...baseConnInput(host, port), name: CONN },
          { dbName: 'shop', collection: 'orders', docs: [{ n: 1 }, { n: 2 }, { n: 3 }] },
        );
        const ws = new WorkspacePage(win);
        await ws.openCollectionFromNavigator('shop', 'orders');
        await ws.openNewScript();
        await editorText(win).click();
        await win.keyboard.press('ControlOrMeta+a');
        await win.keyboard.insertText(SOURCE);
        await win.getByPlaceholder('(use default)').fill('shop');
        await timeout(win).click();
        await win.getByRole('option', { name: '5 min' }).click();
        await editorText(win).click();

        await win.keyboard.press('ControlOrMeta+s');
        const dialog = win.getByRole('dialog', { name: 'Save script' });
        await dialog.getByLabel('Name *').fill('Count orders');
        await win.keyboard.press('Enter');
        await expect(dialog).toHaveCount(0);
        await expect(win.getByTestId('script-save-btn')).toBeDisabled();
        await ws.closeTab('Count orders');
        await expect(win.getByTestId('script-editor')).toHaveCount(0);
      });
    });

    await withAppOnUserData(userDataDir, async (app) => {
      const win = await app.firstWindow();
      await win.waitForLoadState('domcontentloaded');
      await new ConnectionSwitcherPage(win).select(CONN);
      await expectStatusDot(win, CONN, 'connected', 10_000);
      await win.keyboard.press('Escape');
      const ws = new WorkspacePage(win);
      await ws.openNewScript();
      await listButton(win).click();
      await expect(win.getByTestId('saved-preview')).toHaveText(SOURCE);
      await win.getByRole('button', { name: 'Open "Count orders" in a new tab' }).click();

      await expect(ws.tabByName('Count orders')).toHaveAttribute('aria-selected', 'true');
      await expect(editorText(win)).toHaveText(SOURCE);
      await expect(win.getByPlaceholder('(use default)')).toHaveValue('shop');
      await expect(timeout(win)).toHaveValue('5 min');
      await win.getByTestId('script-run-btn').click();
      await expect(win.getByText('3', { exact: true })).toBeVisible({ timeout: 10_000 });
      // Running it is not an edit.
      await expect(win.getByRole('img', { name: 'Unsaved changes' })).toHaveCount(0);

      await editorText(win).click();
      await win.keyboard.insertText(' ');
      await expect(win.getByRole('img', { name: 'Unsaved changes' })).toBeVisible();
      // The tab's dot stands in for its ×, which only the stylesheet decides.
      const close = win.getByRole('button', { name: 'Close Count orders', exact: true });
      await expect(close.locator('.atelier-tab-dot')).toBeVisible();
      await expect(close.locator('.atelier-tab-x')).toBeHidden();

      // At the smallest window the toolbar wraps: Run and Timeout stay whole.
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(900, 700));
      const whole = (el: Element) => el.scrollWidth <= el.clientWidth;
      await expect.poll(() => win.evaluate(() => window.innerWidth)).toBe(900);
      expect(await win.getByTestId('script-run-btn').locator('.mantine-Button-label').evaluate(whole)).toBe(true);
      expect(await timeout(win).evaluate(whole)).toBe(true);
    });
  } finally {
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});
