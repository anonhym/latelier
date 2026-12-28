import fs from 'node:fs';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { baseConnInput, freshUserData, startMemoryServer, stopAllMemoryServers, withAppOnUserData } from '../helpers/e2eApp';
import { WorkspacePage } from './pages';

test.afterAll(stopAllMemoryServers);

type ConnInput = ReturnType<typeof baseConnInput>;
interface BridgeApi {
  conn: { create: (i: ConnInput) => Promise<{ id: string }>; touchUsed: (id: string) => Promise<unknown> };
  prefs: { set: (key: string, value: unknown) => Promise<unknown> };
  tabs: {
    openCollection: (i: { connectionId: string; dbName: string; collection: string }) => Promise<{ id: string }>;
    setActive: (id: string) => Promise<unknown>;
  };
}

/** Twenty saved Connections, `Conn 01` to `Conn 20`; the ids by name. */
async function seed(win: Page, input: ConnInput, opts: { tabs: string[]; pinned: string[]; used: string[] }) {
  return win.evaluate(
    async ({ input, opts }) => {
      const api = (window as unknown as { atelier: BridgeApi }).atelier;
      const ids: Record<string, string> = {};
      for (let i = 1; i <= 20; i += 1) {
        const name = `Conn ${String(i).padStart(2, '0')}`;
        ids[name] = (await api.conn.create({ ...input, name })).id;
      }
      for (const name of opts.used) await api.conn.touchUsed(ids[name]);
      await api.prefs.set('ui.connections.pinned', opts.pinned.map((n) => ids[n]));
      let last: { id: string } | null = null;
      for (const name of opts.tabs) {
        last = await api.tabs.openCollection({ connectionId: ids[name], dbName: 'db', collection: `c-${name.slice(5)}` });
      }
      if (last) await api.tabs.setActive(last.id);
      return ids;
    },
    { input, opts },
  );
}

/** Seeds one launch, quits, and runs `body` in the next one. */
async function afterRelaunch(
  opts: Parameters<typeof seed>[2],
  body: (app: ElectronApplication, win: Page, ws: WorkspacePage) => Promise<void>,
) {
  const { host, port } = await startMemoryServer();
  const userDataDir = freshUserData();
  try {
    await withAppOnUserData(userDataDir, async (app) => {
      const win = await app.firstWindow();
      await new WorkspacePage(win).switcher.waitWelcome();
      await seed(win, baseConnInput(host, port), opts);
    });
    await withAppOnUserData(userDataDir, async (app) => {
      const win = await app.firstWindow();
      const ws = new WorkspacePage(win);
      await expect(ws.switcher.trigger).toBeVisible({ timeout: 10_000 });
      await body(app, win, ws);
    });
  } finally {
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
}

const roots = (ws: WorkspacePage) => ws.navigatorTree.getByTestId('nav-connection');

/** Where the highlighted row is, against the list's own box and its section's header. */
function highlightedBox(ws: WorkspacePage) {
  return ws.switcher.searchInput.evaluate((input) => {
    const row = document.getElementById(input.getAttribute('aria-activedescendant') ?? '')!;
    const header = document.getElementById(row.parentElement!.getAttribute('aria-labelledby')!)!;
    const list = row.closest('[role="listbox"]')!.getBoundingClientRect();
    const box = row.getBoundingClientRect();
    return {
      id: row.id,
      clearOfHeader: box.top >= header.getBoundingClientRect().bottom - 0.5,
      insideList: box.top >= list.top - 0.5 && box.bottom <= list.bottom + 0.5,
    };
  });
}

test('after a relaunch the navigator lists only the Connections in use, and the Switcher lists them all', async () => {
  await afterRelaunch({ tabs: ['Conn 07', 'Conn 03'], pinned: ['Conn 12', 'Conn 07'], used: ['Conn 09'] }, async (_app, win, ws) => {
    // Conn 03 has the Focused Tab, so it connects; Conn 07 has a tab; Conn 12 is only pinned.
    await expect(roots(ws)).toHaveCount(3);
    await expect(roots(ws).nth(0)).toHaveAccessibleName(/^Conn 03\. Connected/, { timeout: 10_000 });
    await expect(roots(ws).nth(1)).toHaveAccessibleName('Conn 07. Not connected. Pinned');
    await expect(roots(ws).nth(2)).toHaveAccessibleName('Conn 12. Not connected. Pinned');
    await expect(ws.navigator.getByText(/not connected/i)).toHaveCount(0);

    await ws.switcher.ensureOpen();
    expect(await ws.switcher.sectionNames('pinned')).toEqual(['Conn 07', 'Conn 12']);
    expect(await ws.switcher.sectionNames('recent')).toEqual(['Conn 03', 'Conn 09']);
    expect(await ws.switcher.sectionNames('all')).toHaveLength(20);

    // A Connection opened from the list gets its root; an explicit Disconnect takes it away.
    await ws.switcher.select('Conn 15');
    const opened = ws.navigatorTree.getByRole('treeitem', { name: /^Conn 15\. Connected/ });
    await expect(opened).toHaveAttribute('aria-expanded', 'true', { timeout: 10_000 });
    await opened.click({ button: 'right' });
    await win.getByRole('menuitem', { name: 'Disconnect', exact: true }).click();
    await win.getByRole('alertdialog').getByRole('button', { name: 'Disconnect', exact: true }).click();
    await expect(roots(ws)).toHaveCount(3);
    // The root that opened the dialog is gone; the keyboard is back on the tree.
    await expect(ws.navigatorTree).toBeFocused();
  });
});

test('the highlighted row is never under a sticky section header, in either direction', async () => {
  await afterRelaunch({ tabs: ['Conn 03'], pinned: ['Conn 12', 'Conn 07'], used: ['Conn 09', 'Conn 10'] }, async (_app, win, ws) => {
    await ws.switcher.ensureOpen();
    await expect(ws.switcher.searchInput).toBeFocused();
    const rows = await ws.switcher.listbox.getByRole('option').count();
    for (const key of ['ArrowDown', 'ArrowUp']) {
      const seen = new Set<string>();
      // One lap and one more, so both wraps are crossed.
      for (let i = 0; i <= rows; i += 1) {
        await win.keyboard.press(key);
        const box = await highlightedBox(ws);
        expect(box, `${key} ${i}`).toMatchObject({ clearOfHeader: true, insideList: true });
        seen.add(box.id);
      }
      expect(seen.size).toBe(rows);
    }
  });
});

test('with none in use the navigator offers the list, and the list fits a short window from every trigger', async () => {
  await afterRelaunch({ tabs: [], pinned: [], used: [] }, async (app, win, ws) => {
    await expect(ws.navigator.getByText('No connection open.')).toBeVisible();
    await expect(roots(ws)).toHaveCount(0);

    const footer = ws.switcher.manageButton;
    for (const height of [900, 600]) {
      await app.evaluate(({ BrowserWindow }, h) => BrowserWindow.getAllWindows()[0].setContentSize(1200, h), height);
      await expect.poll(() => win.evaluate(() => window.innerHeight)).toBe(height);
      for (const name of ['Open connection', 'Open a connection', 'Select a connection']) {
        const trigger = win.getByRole('button', { name, exact: true });
        await trigger.click();
        await expect(ws.switcher.searchInput).toBeFocused();
        await expect(async () => {
          const [top, bottom] = [await ws.switcher.searchInput.boundingBox(), await footer.boundingBox()];
          expect(top!.y).toBeGreaterThanOrEqual(0);
          expect(bottom!.y + bottom!.height).toBeLessThanOrEqual(height);
          expect((await ws.switcher.listbox.boundingBox())!.height).toBeLessThanOrEqual(520);
        }, `${name} at ${height}`).toPass({ timeout: 5000 });
        await win.keyboard.press('Escape');
        await expect(ws.switcher.listbox).toHaveCount(0);
        await expect(trigger).toBeFocused();
      }
    }
  });
});
