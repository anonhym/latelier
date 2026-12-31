import { test, expect, type Locator, type Page } from '@playwright/test';
import { baseConnInput, startMemoryServer, stopAllMemoryServers, withApp } from '../helpers/e2eApp';
import { WorkspacePage } from './pages';
import { seedActiveConnectionWithDocs } from './helpers/uiSeed';
import { expectConsoleClean, expectStatusDot } from './helpers/uiAsserts';

test.afterAll(stopAllMemoryServers);

// The largest page size: long enough to mount rows for more than 50 frames in
// a row, which is where React gives up on a chain of nested updates.
const DOC_COUNT = 500;
const PX_PER_FRAME = 120;

type View = 'Table' | 'Tree' | 'JSON';

/** Opens `DOC_COUNT` documents on one page in `view`. `body` runs with the console watched. */
async function withLongPage(view: View, body: (win: Page, list: Locator) => Promise<void>): Promise<void> {
  const { host, port } = await startMemoryServer();
  await withApp(async (app) => {
    const win = await app.firstWindow();
    await win.waitForLoadState('domcontentloaded');
    await expectConsoleClean(win, async () => {
      await win.evaluate(
        async ({ view: v, pageSize }) => {
          const { prefs } = (
            window as unknown as { atelier: { prefs: { set: (key: string, value: unknown) => Promise<unknown> } } }
          ).atelier;
          await prefs.set('ui.workspace.defaultView', v);
          await prefs.set('ui.workspace.defaultPageSize', pageSize);
        },
        { view, pageSize: DOC_COUNT },
      );
      const docs = Array.from({ length: DOC_COUNT }, (_, i) => ({
        _id: i, name: `name-${i}`, a: i, b: `b${i}`, c: true, d: i / 3, e: 'e', f: null, g: i * 2,
      }));
      await seedActiveConnectionWithDocs(
        win,
        { ...baseConnInput(host, port), name: 'Long Page' },
        { dbName: 'shop', collection: 'orders', docs },
      );
      await expectStatusDot(win, 'Long Page', 'connected');
      await new WorkspacePage(win).openCollectionFromNavigator('shop', 'orders');
      const list = win.getByRole(view === 'Table' ? 'grid' : 'tree', { name: 'Documents', exact: true });
      await expect(list).toBeVisible();
      // Without the full page the scroll is too short to prove anything.
      expect(await list.evaluate((el) => el.scrollHeight)).toBeGreaterThan(DOC_COUNT * 30);
      await body(win, list);
    });
  });
}

/** Moves the list a fixed distance on every animation frame until it stops moving. */
async function scrollToEndByFrames(list: Locator): Promise<number> {
  return list.evaluate(
    (el, px) =>
      new Promise<number>((resolve) => {
        let frames = 0;
        let still = 0;
        const step = () => {
          const before = el.scrollTop;
          el.scrollTop = before + px;
          frames++;
          still = el.scrollTop === before ? still + 1 : 0;
          if (still > 5 || !el.isConnected) resolve(frames);
          else requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }),
    PX_PER_FRAME,
  );
}

const ROW_ID: Record<View, string> = { Table: 'table-row-', Tree: 'tree-row-', JSON: 'json-row-' };

for (const view of ['Table', 'Tree', 'JSON'] as const) {
  test(`${view}: a steady scroll through ${DOC_COUNT} documents reaches the last one`, async () => {
    await withLongPage(view, async (win, list) => {
      // Rows slide under a resting pointer, as they do under a real scroll.
      await list.hover();
      const frames = await scrollToEndByFrames(list);

      expect(frames).toBeGreaterThan(100);
      await expect(win.locator(`#${ROW_ID[view]}${DOC_COUNT - 1}`)).toBeInViewport();
      await expect(win.getByRole('button', { name: 'Reload' })).toHaveCount(0);

      // The list still works where it landed: the keyboard goes back to the top.
      await list.focus();
      await win.keyboard.press('End');
      await expect(list).toHaveAttribute('aria-activedescendant', `${ROW_ID[view]}${DOC_COUNT - 1}`);
      await win.keyboard.press('Home');
      await expect(win.locator(`#${ROW_ID[view]}0`)).toBeInViewport();
    });
  });
}

test('Table row controls: the tooltip opens on hover, and the full value returns focus on Escape', async () => {
  await withLongPage('Table', async (win, list) => {
    const row = win.locator('#table-row-1');
    await row.hover();
    await row.getByRole('button', { name: 'Edit document 1' }).hover();
    const tip = win.getByRole('tooltip');
    await expect(tip).toHaveText('Edit document');
    const tipBox = (await tip.boundingBox())!;
    const rowBox = (await row.boundingBox())!;
    expect(Math.abs(tipBox.y + tipBox.height - rowBox.y)).toBeLessThan(20);

    const cell = row.locator('[data-cell-key="1:name"]');
    await cell.hover();
    await expect(tip).toBeHidden();
    const trigger = cell.getByRole('button', { name: 'Expand cell value' });
    await trigger.click();
    const dialog = win.getByRole('dialog', { name: 'Full value' });
    await expect(dialog).toBeFocused();
    await expect(dialog).toContainText('"name-1"');
    await win.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
    await expect(list).toBeVisible();
  });
});
