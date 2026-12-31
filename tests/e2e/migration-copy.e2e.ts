import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';
import { _electron as electron } from 'playwright';
import BetterSqlite3 from 'better-sqlite3';

const here = path.dirname(fileURLToPath(import.meta.url));

/** One boot of the built app, until its window has loaded, then a normal quit. */
async function boot(userDataDir: string): Promise<void> {
  const app = await electron.launch({
    args: [path.resolve(here, '../..', 'dist-electron/main.js')],
    env: { ...process.env, ATELIER_USER_DATA_DIR: userDataDir, NODE_ENV: 'test' },
  });
  try {
    const win = await app.firstWindow();
    await win.waitForLoadState('domcontentloaded');
  } finally {
    await app.close();
  }
}

test('an upgrade leaves a copy of the database until the next successful start', async () => {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-e2e-copy-'));
  const copies = () => fs.readdirSync(userDataDir).filter((n) => n.includes('.bak'));
  try {
    await boot(userDataDir);
    expect(copies(), 'a new database has nothing to copy').toEqual([]);

    // Migration 029 only rewrites tab state, so it can run a second time: this
    // is a database from the version before it.
    const db = new BetterSqlite3(path.join(userDataDir, 'latelier.db'));
    db.exec('UPDATE schema_version SET version = 28');
    db.close();

    await boot(userDataDir);
    expect(copies()).toEqual(['latelier.db.v28.bak']);

    await boot(userDataDir);
    expect(copies()).toEqual([]);
  } finally {
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});
