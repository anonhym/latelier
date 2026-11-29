import { test, expect, type Page } from '@playwright/test';
import { baseConnInput, startMemoryServer, stopAllMemoryServers, withApp } from '../helpers/e2eApp';

test.afterAll(stopAllMemoryServers);

/**
 * Nothing in the sidebar or the main area runs over the status bar. The shell
 * stacks regions in flex columns, and a region sized to its whole column's
 * height (the navigator once was, under the Databases/Agents switch) is pushed
 * down past the status bar. jsdom has no layout, so only a real window shows it.
 *
 * Every rendered box under the two shell regions must end where the status bar
 * starts. A box that scrolls or clips its overflow is checked, but not what it
 * holds: that content is meant to run longer than the box. The roots themselves
 * are skipped: AppShell.Main spans the window and keeps the footer clear with
 * padding.
 */
async function boxesOverStatusBar(win: Page): Promise<string[]> {
  const statusBar = win.getByTestId('status-bar');
  await expect(statusBar).toBeVisible();
  const statusTop = (await statusBar.boundingBox())!.y;
  return win.evaluate((limit) => {
    const over: string[] = [];
    const name = (el: Element): string => {
      const id = el.getAttribute('data-testid') ?? el.getAttribute('aria-label') ?? el.getAttribute('role');
      return `${el.tagName.toLowerCase()}${id ? `[${id}]` : ''}${el.className && typeof el.className === 'string' ? `.${el.className.split(' ')[0]}` : ''}`;
    };
    const walk = (el: Element, path: string): void => {
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || style.position === 'fixed') return;
      const box = el.getBoundingClientRect();
      const here = `${path} > ${name(el)}`;
      if (box.height > 0 && box.bottom > limit + 0.5) over.push(`${here} ends at ${Math.round(box.bottom)}, status bar at ${Math.round(limit)}`);
      if (/auto|scroll|hidden|clip/.test(style.overflowY)) return;
      for (const child of el.children) walk(child, here);
    };
    for (const root of document.querySelectorAll('.mantine-AppShell-navbar, .mantine-AppShell-main')) {
      for (const child of root.children) walk(child, name(root));
    }
    return over;
  }, statusTop);
}

test('nothing in the sidebar or main area runs over the status bar, in Databases and Agents mode', async () => {
  const mongo = await startMemoryServer();
  await withApp(async (app) => {
    const win = await app.firstWindow();
    await win.waitForLoadState('domcontentloaded');
    await win.evaluate(
      async ({ input }) => {
        const api = (window as unknown as {
          atelier: { conn: { create: (i: unknown) => Promise<{ id: string }> }; mongo: { connect: (id: string) => Promise<unknown> } };
        }).atelier;
        const created = await api.conn.create(input);
        await api.mongo.connect(created.id);
      },
      { input: baseConnInput(mongo.host, mongo.port) },
    );
    await win.reload();

    await expect(win.getByLabel('Database navigator')).toBeVisible();
    expect(await boxesOverStatusBar(win)).toEqual([]);

    await win.getByRole('tablist', { name: 'Sidebar mode' }).getByRole('tab', { name: /Agents/ }).click();
    await expect(win.getByTestId('agents-sidebar')).toBeVisible();
    expect(await boxesOverStatusBar(win)).toEqual([]);
  });
});
