import path from 'node:path';
import { test, expect } from '@playwright/test';
import { baseConnInput, startMemoryServer, stopAllMemoryServers, withApp } from '../helpers/e2eApp';
import { WorkspacePage } from './pages';
import { seedActiveConnectionWithDocs } from './helpers/uiSeed';
import { expectConsoleClean } from './helpers/uiAsserts';

test.afterAll(stopAllMemoryServers);

// A03 §3.1. Run from inside the editor is the case a component test cannot
// vouch for: the text is rewritten under the focused CodeMirror view.
test('aggregation: Format stages on run rewrites the stage that has focus', async () => {
  const { host, port } = await startMemoryServer();
  const shots = process.env.ATELIER_SHOTS_DIR;

  await withApp(async (app) => {
    const win = await app.firstWindow();
    await win.waitForLoadState('domcontentloaded');
    const shot = async (name: string) => {
      if (shots) await win.screenshot({ path: path.join(shots, name) });
    };

    await expectConsoleClean(win, async () => {
      await seedActiveConnectionWithDocs(
        win,
        { ...baseConnInput(host, port), name: 'Format Target' },
        { dbName: 'shop', collection: 'orders', docs: [{ sku: 'apple-001', status: 'paid' }] },
      );
      await win.getByRole('button', { name: 'Settings' }).click();
      await win.getByRole('tab', { name: 'Editor and startup' }).click();
      const toggle = win.getByRole('switch', { name: 'Format stages on run' });
      await expect(toggle).not.toBeChecked();
      // Mantine draws the switch over its input; click the visible track.
      await toggle.click({ force: true });
      await expect(toggle).toBeChecked();
      await shot('format-on-run-setting.png');
      await win.keyboard.press('Escape');

      const ws = new WorkspacePage(win);
      await ws.openCollectionFromNavigator('shop', 'orders');
      await ws.tablist.getByRole('tab', { name: /Aggregation/ }).click();
      await win.getByRole('button', { name: '$match', exact: true }).click();

      const body = win.locator('[data-testid="stage-body-editor-1"] .cm-content');
      await body.click();
      const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
      await win.keyboard.press(`${mod}+A`);
      await win.keyboard.press('Backspace');
      await win.keyboard.type('{"status":"paid"}');
      await win.keyboard.press(`${mod}+Enter`);

      await expect(win.getByText('apple-001').first()).toBeVisible({ timeout: 8000 });
      const lines = body.locator('.cm-line');
      await expect(lines).toHaveText(['{', '  "status": "paid"', '}']);
      // Leaving the editor must not put the typed text back.
      await body.blur();
      await expect(lines).toHaveText(['{', '  "status": "paid"', '}']);
      await shot('format-on-run-stage.png');
    });
  });
});
