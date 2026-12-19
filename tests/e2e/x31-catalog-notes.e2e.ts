import { test, expect, type Page } from '@playwright/test';
import { MongoClient } from 'mongodb';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { envelopeBody } from '../helpers/agentSocket';
import { assertBridgeBuiltOnCi, bridgeBinaryPresent } from '../helpers/bridgeBinary';
import { isCi } from '../helpers/ci';
import { baseConnInput, startMemoryServer, stopAllMemoryServers, withApp } from '../helpers/e2eApp';
import { WorkspacePage } from './pages';
import { seedActiveConnectionWithDocs } from './helpers/uiSeed';
import { expectConsoleClean } from './helpers/uiAsserts';

test.afterAll(stopAllMemoryServers);

const DOCS_ORDERS = [{ _id: 'o1', amount: 10, status: 'paid' }];
const COLLECTION_NOTE = 'One row per order.';
const NOTE_TEXT = 'Gross amount in cents, before tax.';

/**
 * X31 — two Connections to two servers that hold the same `shop.orders` join a
 * Family. The user notes `orders.amount` on one member; the Note shows in
 * Structure on the other, then in that member's table header tooltip. The
 * Collection Note is checked on the navigator row's tooltip.
 */
test('a Note written on one member of a Family shows in Structure on a second member', async () => {
  const serverA = await startMemoryServer();
  const serverB = await startMemoryServer();

  await withApp(async (app) => {
    const win = await app.firstWindow();
    await win.waitForLoadState('domcontentloaded');

    await expectConsoleClean(win, async () => {
      await seedActiveConnectionWithDocs(
        win,
        { ...baseConnInput(serverA.host, serverA.port), name: 'Client A' },
        { dbName: 'shop', collection: 'orders', docs: DOCS_ORDERS },
      );
      await seedActiveConnectionWithDocs(
        win,
        { ...baseConnInput(serverB.host, serverB.port), name: 'Client B' },
        { dbName: 'shop', collection: 'orders', docs: DOCS_ORDERS },
      );
      const ws = new WorkspacePage(win);
      const switcher = ws.switcher;

      // --- both Connections join a new Family ---------------------------------
      await switcher.openExpandedTable();
      const table = switcher.expandedTableDialog;
      await table.getByRole('checkbox', { name: 'Check all shown connections' }).check();
      await table.getByRole('button', { name: 'Add to family…' }).click();
      const add = win.getByRole('dialog', { name: /Add 2 connections to a family/ });
      await add.getByRole('combobox', { name: 'Family' }).selectOption({ label: 'New family…' });
      await add.getByLabel('New family name').fill('Acme');
      await add.getByRole('button', { name: 'Create family' }).click();
      await expect(add).toBeHidden();
      await win.keyboard.press('Escape');
      await expect(table).toBeHidden();

      // --- the user notes orders.amount in Structure on A ---------------------
      // Choosing B in the Switcher revealed B's root; both roots list a `shop`, so open A's first.
      await ws.expandNavigatorRoot('Client A');
      await ws.openCollectionFromNavigator('shop', 'orders');
      await ws.tablist.getByRole('tab', { name: /Schema & indexes/ }).click();
      await win.getByRole('button', { name: 'Add note: amount' }).click();
      await win.getByRole('textbox', { name: 'Note on amount' }).fill(NOTE_TEXT);
      await win.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(win.getByText(NOTE_TEXT)).toBeVisible({ timeout: 5000 });

      // --- B shows the same Note, written by nobody on B ----------------------
      // Both roots list a `shop`; collapse A's so the navigator's row names address B's.
      await win.getByRole('treeitem', { name: /^Client A\./ }).click();
      await win.getByRole('treeitem', { name: /^Client B\./ }).click();
      await ws.openCollectionFromNavigator('shop', 'orders');
      await ws.tablist.getByRole('tab', { name: /Schema & indexes/ }).click();
      await expect(win.getByText(NOTE_TEXT)).toBeVisible({ timeout: 10_000 });

      // --- the same Note is B's table header tooltip --------------------------
      await ws.tablist.getByRole('tab', { name: /Documents/ }).click();
      await ws.viewTableButton.click();
      await expect(ws.tableHeader('amount')).toHaveAttribute('title', new RegExp(`Note: ${NOTE_TEXT}`), { timeout: 10_000 });

      // --- a Collection Note is the navigator row's tooltip -------------------
      await ws.tablist.getByRole('tab', { name: /Schema & indexes/ }).click();
      await win.getByRole('button', { name: 'Add a note: shop.orders' }).click();
      await win.getByRole('textbox', { name: 'Note on shop.orders' }).fill(COLLECTION_NOTE);
      await win.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(ws.collectionRow('shop', 'orders')).toHaveAttribute('title', COLLECTION_NOTE, { timeout: 10_000 });
    });
  });
});

/**
 * X31 §5.5, §6 and §7, end to end through the built bridge. An Agent submits
 * two Notes: the toast offers Review, the user ticks one and saves it, and the
 * Agent reads one accepted and one declined. Then the user allows "Save Notes
 * without asking" on the Agent page (main's own dialog, answered in main): a
 * submitted Note lands in Structure marked Unreviewed, and Keep clears the mark.
 * Skips where the bridge was not built, fails on CI.
 */
const AGENT_DB = 'x31_agent_notes';
const AGENT_NAME = 'E2E Notes Agent';

type AgentApi = {
  conn: { create: (i: unknown) => Promise<{ id: string }> };
  mongo: { connect: (id: string) => Promise<unknown> };
  tabs: { openCollection: (i: unknown) => Promise<{ id: string }> };
  agentAccess: {
    requestEnable: () => Promise<{ enabled: boolean }>;
    connectClient: (i: unknown) => Promise<{ tokenId?: string }>;
    setShared: (i: unknown) => Promise<{ shared: boolean }>;
    getState: () => Promise<{ socketPath: string }>;
  };
};

interface Snippet {
  mcpServers: { latelier: { command: string; args: string[]; env: Record<string, string> } };
}

const stateOf = (win: Page) => win.evaluate(() => (window as unknown as { atelier: AgentApi }).atelier.agentAccess.getState());

test('an Agent proposes Notes the user saves in part, and a trusted Agent\'s Note is saved Unreviewed until kept', async () => {
  test.skip(!bridgeBinaryPresent() && !isCi(), 'the Agent Bridge is not built (no Rust toolchain: scripts/build-bridge.mjs only warned)');
  test.setTimeout(180_000);
  assertBridgeBuiltOnCi();
  const mongo = await startMemoryServer();
  const seed = new MongoClient(mongo.server.getUri());
  await seed.connect();
  try {
    await seed.db(AGENT_DB).collection('orders').insertMany([
      { _id: 1, status: 'paid', amount: 10 },
      { _id: 2, status: 'shipped', amount: 20 },
    ] as never);
  } finally {
    await seed.close();
  }

  await withApp(async (app, userDataDir) => {
    const win = await app.firstWindow();
    await win.waitForLoadState('domcontentloaded');
    await app.evaluate(({ dialog, clipboard }) => {
      const g = globalThis as unknown as { __x31n: { clipboard: string[]; current: string } };
      g.__x31n = { clipboard: [], current: '' };
      dialog.showMessageBox = (async (...args: unknown[]) => {
        const box = args[args.length - 1] as { title: string; buttons: string[] };
        const pick = (label: string) => box.buttons.indexOf(label);
        let response = 0;
        if (box.title === 'Turn on Agent Access?') response = pick('Turn on');
        else if (box.title === 'Share with Agents?') response = pick('Share');
        else if (box.title === 'Copy setup') response = pick('Copy setup');
        else if (box.title === 'Save Notes without asking') response = pick('Allow');
        return { response, checkboxChecked: false };
      }) as typeof dialog.showMessageBox;
      clipboard.writeText = (async (text: string) => {
        g.__x31n.clipboard.push(text);
        g.__x31n.current = text;
      }) as typeof clipboard.writeText;
      clipboard.readText = (async () => g.__x31n.current) as typeof clipboard.readText;
      clipboard.clear = (() => {
        g.__x31n.current = '';
      }) as typeof clipboard.clear;
    });

    const connectionId = await win.evaluate(
      async ({ input, db }) => {
        const api = (window as unknown as { atelier: AgentApi }).atelier;
        const created = await api.conn.create(input);
        await api.mongo.connect(created.id);
        await api.tabs.openCollection({ connectionId: created.id, dbName: db, collection: 'orders' });
        await api.agentAccess.requestEnable();
        await api.agentAccess.connectClient({ name: 'E2E Notes Agent', client: 'claude-code' });
        await api.agentAccess.setShared({ connectionId: created.id, shared: true });
        return created.id;
      },
      { input: { ...baseConnInput(mongo.host, mongo.port), name: 'X31 Agent Shop' }, db: AGENT_DB },
    );
    await win.reload();
    await win.waitForLoadState('domcontentloaded');
    const ws = new WorkspacePage(win);
    await expect(win.getByRole('tab', { name: /orders/, selected: true })).toBeVisible({ timeout: 15_000 });

    const clipboard = await app.evaluate(() => (globalThis as unknown as { __x31n: { clipboard: string[] } }).__x31n.clipboard);
    const server = (JSON.parse(clipboard[0]!) as Snippet).mcpServers.latelier;
    const { socketPath } = await stateOf(win);
    const client = new Client({ name: 'x31-agent-notes', version: '1.0' });
    await client.connect(
      new StdioClientTransport({
        command: server.command,
        args: server.args,
        env: { ...server.env, LATELIER_AGENT_SOCKET: socketPath, HOME: userDataDir, USERPROFILE: userDataDir, APPDATA: userDataDir },
        stderr: 'pipe',
      }),
    );
    const textOf = (r: { content?: unknown }) => (r.content as Array<{ text?: string }>)[0]?.text ?? '';
    const submit = async (notes: Array<{ field: string; text: string }>) => {
      const res = await client.callTool({ name: 'submit_notes', arguments: { connectionId, database: AGENT_DB, collection: 'orders', notes } });
      expect(res.isError).toBeUndefined();
      return JSON.parse(envelopeBody(textOf(res))) as { results: Array<{ status: string }>; proposalId?: string };
    };
    const proposalLines = async (proposalId: string) =>
      JSON.parse(envelopeBody(textOf(await client.callTool({ name: 'get_proposal', arguments: { proposalId } })))) as {
        status: string;
        lines: Array<{ field: string; status: string }>;
      };

    try {
      // Two Notes, proposed: nothing is written, and the toast offers Review.
      const proposed = await submit([
        { field: 'status', text: 'Where the order is in its life.' },
        { field: 'amount', text: 'Gross amount in cents.' },
      ]);
      expect(proposed.results.map((r) => r.status)).toEqual(['waiting for the user', 'waiting for the user']);
      const toast = win.getByRole('region', { name: 'Agent requests' }).getByTestId('agent-toast-note-proposal');
      await expect(toast).toContainText(`${AGENT_NAME} proposes 2 notes on ${AGENT_DB}.orders`);
      expect((await proposalLines(proposed.proposalId!)).status).toBe('pending');

      // Review: every line is ticked; the user unticks `amount` and saves the rest.
      await toast.getByRole('button', { name: 'Review' }).click();
      const dialog = win.getByTestId('note-proposal-review');
      await expect(dialog.getByRole('checkbox', { name: 'status' })).toBeChecked();
      await expect(dialog.getByRole('checkbox', { name: 'amount' })).toBeChecked();
      await expect(dialog).toContainText('No note yet');
      await dialog.getByRole('checkbox', { name: 'amount' }).uncheck();
      await dialog.getByRole('button', { name: 'Save ticked' }).click();
      await expect(dialog).toHaveCount(0);
      await expect
        // The lines come back in no promised order: compare by field.
        .poll(async () => (await proposalLines(proposed.proposalId!)).lines.sort((a, b) => a.field.localeCompare(b.field)))
        .toEqual([
          { field: 'amount', status: 'declined' },
          { field: 'status', status: 'accepted' },
        ]);

      // The saved Note is in Structure, and is the user's: no Unreviewed mark.
      await ws.tablist.getByRole('tab', { name: /Schema & indexes/ }).click();
      await expect(win.getByText('Where the order is in its life.')).toBeVisible({ timeout: 10_000 });
      await expect(win.getByTestId('note-unreviewed')).toHaveCount(0);

      // The Agent page: turning on "Save Notes without asking" asks in main's own dialog.
      await win.getByRole('tablist', { name: 'Sidebar mode' }).getByRole('tab', { name: /Agents/ }).click();
      await win.getByTestId('agents-sidebar-agent').filter({ hasText: AGENT_NAME }).click();
      const page = win.getByTestId('agents-page-agent');
      await expect(page.getByTestId('agent-unreviewed-count')).toHaveText('0 unreviewed notes');
      await page.getByRole('switch', { name: /Save Notes without asking/ }).click({ force: true });
      await expect(page.getByRole('switch', { name: /Save Notes without asking/ })).toBeChecked();

      // Now a Note is saved at once, marked Unreviewed, and counted on the Agent page and in Needs you.
      const saved = await submit([{ field: 'amount', text: 'Gross amount in cents.' }]);
      expect(saved.results.map((r) => r.status)).toEqual(['saved']);
      await expect(page.getByTestId('agent-unreviewed-count')).toHaveText('1 unreviewed note');
      await win.getByTestId('agents-sidebar-home').click();
      await expect(win.getByTestId('needs-you-unreviewed')).toContainText(`${AGENT_NAME} saved 1 note you have not reviewed`);

      // In Structure the Note shows its author, and Keep clears the mark but keeps the Note.
      await win.getByRole('tablist', { name: 'Sidebar mode' }).getByRole('tab', { name: /Databases/ }).click();
      await ws.tablist.getByRole('tab', { name: /Schema & indexes/ }).click();
      await expect(win.getByTestId('note-unreviewed')).toHaveText(`Unreviewed · ${AGENT_NAME}`, { timeout: 10_000 });
      await win.getByRole('button', { name: 'Keep: amount' }).click();
      await expect(win.getByTestId('note-unreviewed')).toHaveCount(0);
      await expect(win.getByText('Gross amount in cents.')).toBeVisible();
    } finally {
      await client.close();
    }
  });
});
