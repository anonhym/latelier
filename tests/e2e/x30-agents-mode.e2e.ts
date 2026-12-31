import { test, expect, type Page } from '@playwright/test';
import type { ElectronApplication } from 'playwright';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { assertBridgeBuiltOnCi, bridgeBinaryPresent } from '../helpers/bridgeBinary';
import { isCi } from '../helpers/ci';
import { connectAgent } from '../helpers/agentSocket';
import { baseConnInput, startMemoryServer, stopAllMemoryServers, withApp } from '../helpers/e2eApp';

test.afterAll(stopAllMemoryServers);

/**
 * X30, end to end, through the UI: Agents mode from the sidebar switch, Home's
 * checklist, the Shared switch, the Connect an Agent panel, then a real bridge
 * started with the setup the panel copied. Main's native dialogs cannot be
 * clicked, so they are answered in main, and the clipboard is captured there
 * so a run never touches the developer's own.
 *
 * Needs the built bridge (`scripts/build-bridge.mjs`). A developer machine
 * without a Rust toolchain skips; CI fails.
 */
test.skip(!bridgeBinaryPresent() && !isCi(), 'the Agent Bridge is not built (no Rust toolchain: scripts/build-bridge.mjs only warned)');

const CONNECTION_NAME = 'X30 Target';
const AGENT_NAME = 'E2E laptop';

interface Captured {
  boxes: string[];
  /** Each box's message, in the same order as `boxes`. */
  messages: string[];
  clipboard: string[];
  current: string;
}

interface Snippet {
  mcpServers: { latelier: { command: string; args: string[]; env: Record<string, string> } };
}

/**
 * Answers main's native dialogs by their title and keeps the clipboard in
 * main, so a run never touches the developer's own. What each dialog said is
 * kept in `__x30`.
 */
async function stubMainDialogsAndClipboard(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ dialog, clipboard }) => {
    const g = globalThis as unknown as { __x30: Captured };
    g.__x30 = { boxes: [], messages: [], clipboard: [], current: '' };
    dialog.showMessageBox = (async (...args: unknown[]) => {
      const box = args[args.length - 1] as { title: string; message: string; buttons: string[] };
      g.__x30.boxes.push(box.title);
      g.__x30.messages.push(box.message);
      const pick = (label: string) => box.buttons.indexOf(label);
      let response = 0;
      if (box.title === 'Turn on Agent Access?') response = pick('Turn on');
      else if (box.title === 'Share with Agents?') response = pick('Share');
      else if (box.title === 'Copy setup') response = pick('Copy setup');
      else if (box.title === 'Clear ended sessions?') response = pick('Delete');
      return { response, checkboxChecked: false };
    }) as typeof dialog.showMessageBox;
    clipboard.writeText = (async (text: string) => {
      g.__x30.clipboard.push(text);
      g.__x30.current = text;
    }) as typeof clipboard.writeText;
    clipboard.readText = (async () => g.__x30.current) as typeof clipboard.readText;
    clipboard.clear = (() => {
      g.__x30.current = '';
    }) as typeof clipboard.clear;
  });
}

/** One Connection and one Agent, with Agent Access on: what a client needs to connect over the app's socket. */
async function enableAgentAccess(
  app: ElectronApplication,
  win: Page,
  mongo: { host: string; port: number },
): Promise<{ token: string; socketPath: string }> {
  await stubMainDialogsAndClipboard(app);

  // The sidebar's mode switch needs one Connection; the reload lets the renderer list it.
  await win.evaluate(
    async ({ input }) => {
      const api = (window as unknown as { atelier: { conn: { create: (i: unknown) => Promise<{ id: string }> } } }).atelier;
      await api.conn.create(input);
    },
    { input: { ...baseConnInput(mongo.host, mongo.port), name: CONNECTION_NAME } },
  );
  await win.reload();

  // Agent Access on, and one Agent: main's dialogs answered by the stub.
  type Api = {
    agentAccess: {
      requestEnable: () => Promise<{ enabled: boolean }>;
      connectClient: (i: { name: string; client: string }) => Promise<unknown>;
      getState: () => Promise<{ socketPath: string }>;
    };
  };
  expect(await win.evaluate(() => (window as unknown as { atelier: Api }).atelier.agentAccess.requestEnable())).toEqual({ enabled: true });
  await win.evaluate((name) => (window as unknown as { atelier: Api }).atelier.agentAccess.connectClient({ name, client: 'claude-code' }), AGENT_NAME);
  const clipboard = await app.evaluate(() => (globalThis as unknown as { __x30: Captured }).__x30.clipboard);
  expect(clipboard).toHaveLength(1);
  const token = (JSON.parse(clipboard[0]!) as Snippet).mcpServers.latelier.env.LATELIER_AGENT_TOKEN!;
  const socketPath = await win.evaluate(() => (window as unknown as { atelier: Api }).atelier.agentAccess.getState().then((st) => st.socketPath));
  return { token, socketPath };
}

test('Agents mode: turn on, share from Home, connect through the panel, and see the session', async () => {
  test.setTimeout(120_000);
  assertBridgeBuiltOnCi();
  const mongo = await startMemoryServer();

  await withApp(async (app, userDataDir) => {
    const win = await app.firstWindow();
    await win.waitForLoadState('domcontentloaded');
    const captured = () => app.evaluate(() => (globalThis as unknown as { __x30: Captured }).__x30);

    await stubMainDialogsAndClipboard(app);

    // One open Connection, not shared. The reload lets the renderer list it.
    await win.evaluate(
      async ({ input }) => {
        const api = (window as unknown as { atelier: { conn: { create: (i: unknown) => Promise<{ id: string }> }; mongo: { connect: (id: string) => Promise<unknown> } } }).atelier;
        const created = await api.conn.create(input);
        await api.mongo.connect(created.id);
      },
      { input: { ...baseConnInput(mongo.host, mongo.port), name: CONNECTION_NAME } },
    );
    await win.reload();

    // The switch opens Agents mode on Home, in the one Agents tab.
    await win.getByRole('tablist', { name: 'Sidebar mode' }).getByRole('tab', { name: /Agents/ }).click();
    await expect(win.getByTestId('agents-tab')).toHaveAttribute('aria-label', 'Agents · Home');
    await expect(win.getByTestId('agents-status-line')).toHaveText('Agent Access is off');

    // Turn on from the checklist: main asks, then the step is done.
    await win.getByTestId('agents-setup-enable').getByRole('button', { name: 'Turn on Agent Access' }).click();
    await expect(win.getByTestId('agents-setup-enable')).toHaveAttribute('data-done', 'true');
    await expect(win.getByTestId('agents-status-line')).toHaveText('Agent Access is on · no live sessions');

    // Share from Home's Connections table.
    const row = win.getByTestId('agents-connection-row').filter({ hasText: CONNECTION_NAME });
    await row.getByRole('switch', { name: `Share ${CONNECTION_NAME} with Agents` }).click({ force: true });
    await expect(win.getByTestId('agents-setup-share')).toHaveAttribute('data-done', 'true');
    await expect(row.getByRole('switch', { name: `Share ${CONNECTION_NAME} with Agents` })).toBeChecked();
    await expect(row).toContainText('Open · reachable');

    // Connect an Agent through the panel.
    await win.getByTestId('agents-setup-connect').getByRole('button', { name: 'Connect an Agent' }).click();
    await win.getByLabel('Name', { exact: true }).fill(AGENT_NAME);
    await win.getByRole('tablist', { name: 'Client' }).getByRole('tab', { name: 'Claude Code (JSON)' }).click();
    await win.getByTestId('connect-step-1').getByRole('button').click();
    await expect(win.getByTestId('connect-copied')).toContainText('Copied to your clipboard at');
    await expect(win.getByTestId('connect-waiting')).toBeVisible();

    const afterCopy = await captured();
    expect(afterCopy.boxes).toEqual(['Turn on Agent Access?', 'Share with Agents?', 'Copy setup']);
    expect(afterCopy.clipboard).toHaveLength(1);
    const server = (JSON.parse(afterCopy.clipboard[0]!) as Snippet).mcpServers.latelier;
    const token = server.env.LATELIER_AGENT_TOKEN!;
    expect(token).toMatch(/^[A-Za-z0-9_-]{20,}$/);

    // The pasted setup, run as a client would run it. HOME is a throwaway, so
    // the socket is named rather than found through the real profile.
    const socketPath = await win.evaluate(() =>
      (window as unknown as { atelier: { agentAccess: { getState: () => Promise<{ socketPath: string }> } } }).atelier.agentAccess
        .getState()
        .then((st) => st.socketPath),
    );
    const client = new Client({ name: 'x30-e2e', version: '1.0' });
    await client.connect(
      new StdioClientTransport({
        command: server.command,
        args: server.args,
        env: { ...server.env, LATELIER_AGENT_SOCKET: socketPath, HOME: userDataDir, USERPROFILE: userDataDir, APPDATA: userDataDir },
        stderr: 'pipe',
      }),
    );
    try {
      const listed = await client.callTool({ name: 'list_connections', arguments: {} });
      expect((listed.content as Array<{ text?: string }>)[0]?.text ?? '').toContain(CONNECTION_NAME);

      // The panel turns to Connected, and the sidebar shows the Agent with its live session.
      await expect(win.getByTestId('connect-connected')).toContainText('Connected: x30-e2e 1.0');
      await expect(win.getByTestId('agents-sidebar-agent').filter({ hasText: AGENT_NAME })).toBeVisible();
      await expect(win.getByTestId('agents-sidebar-live-session')).toHaveCount(1);

      // The session's page lists the call the bridge made, in its Activity.
      await win.getByTestId('agents-sidebar-live-session').click();
      const sessionPage = win.getByTestId('agents-page-session');
      await expect(sessionPage.getByTestId('session-identity')).toContainText(AGENT_NAME);
      await expect(sessionPage.getByTestId('activity-row').filter({ hasText: 'list_connections' })).toHaveCount(1);

      // Home: every step done, so the checklist is gone, and the status line counts the session.
      await win.getByTestId('agents-sidebar-home').click();
      await expect(win.getByTestId('agents-status-line')).toHaveText('Agent Access is on · 1 live session from 1 Agent');
      await expect(win.getByTestId('agents-setup')).toHaveCount(0);

      // The token went to the clipboard only, never to the page.
      expect(await win.content()).not.toContain(token);
    } finally {
      await client.close();
    }
  });
});

test('Agent page: forty sessions, the empties hidden and counted, a new session keeps the loaded pages, and Clear ended sessions', async () => {
  test.setTimeout(180_000);
  assertBridgeBuiltOnCi();
  const mongo = await startMemoryServer();

  await withApp(async (app) => {
    const win = await app.firstWindow();
    await win.waitForLoadState('domcontentloaded');
    const { token, socketPath } = await enableAgentAccess(app, win, mongo);

    // Forty sessions, recorded by the server as any client's would be: the
    // handshake and the MCP initialize, over the app's socket. Six make a call;
    // the other thirty-four connect and leave, which is what an empty session is.
    const BUSY = new Set([3, 9, 15, 21, 27, 33]);
    for (let i = 0; i < 40; i++) {
      const name = BUSY.has(i) ? `busy-${String(i).padStart(2, '0')}` : `empty-${String(i).padStart(2, '0')}`;
      const agent = await connectAgent(socketPath, token, { name, version: '1.0' });
      try {
        if (BUSY.has(i)) await agent.client.callTool({ name: 'list_connections', arguments: {} });
      } finally {
        await agent.close();
        await agent.closed;
      }
    }

    await win.getByRole('tablist', { name: 'Sidebar mode' }).getByRole('tab', { name: /Agents/ }).click();
    await win.getByTestId('agents-sidebar-agent').filter({ hasText: AGENT_NAME }).click();
    const page = win.getByTestId('agents-page-agent');
    const rows = page.getByTestId('agent-page-session');
    const count = page.getByTestId('agent-sessions-count');

    // The empties are hidden by default, and the header says how many.
    await expect(count).toHaveText('40 sessions · 34 empty hidden');
    await expect(rows).toHaveCount(6);
    await expect(page.getByTestId('agent-page-session-where').filter({ hasText: /^empty-/ })).toHaveCount(0);
    await expect(page.getByTestId('agent-page-session-where').filter({ hasText: /^busy-/ })).toHaveCount(6);

    // Showing them reads the first page of twenty; Show more reads the second.
    await page.getByRole('checkbox', { name: 'Hide empty sessions' }).uncheck();
    await expect(count).toHaveText('40 sessions');
    await expect(rows).toHaveCount(20);
    await page.getByRole('button', { name: 'Show more' }).click();
    await expect(rows).toHaveCount(40);
    // Newest first: the very first session is the last row.
    await expect(rows.last().getByTestId('agent-page-session-where')).toHaveText('empty-00');

    // A session that starts now joins the top of the list; the two pages stay.
    const live = await connectAgent(socketPath, token, { name: 'live-now', version: '1.0' });
    try {
      await expect(rows).toHaveCount(41);
      await expect(rows.first().getByTestId('agent-page-session-where')).toHaveText('live-now');
      await expect(rows.first()).toHaveAttribute('data-live', 'true');
      await expect(rows.last().getByTestId('agent-page-session-where')).toHaveText('empty-00');
      await expect(count).toHaveText('41 sessions');

      // Clear the empty ones. Main asks with the count, and the stub says Delete.
      await page.getByRole('button', { name: 'More session actions' }).click();
      await win.getByRole('menuitem', { name: 'Clear ended sessions…' }).click();
      const dialog = win.getByRole('dialog', { name: 'Clear ended sessions' });
      await expect(dialog.getByRole('radio', { name: 'Empty sessions only' })).toBeChecked();
      await dialog.getByRole('button', { name: 'Continue…' }).click();

      await expect(rows).toHaveCount(7);
      await expect(count).toHaveText('7 sessions');
      await expect(page.getByTestId('agent-page-session-where').filter({ hasText: /^empty-/ })).toHaveCount(0);
      // The six that called, and the session still live.
      await expect(page.getByTestId('agent-page-session-where').filter({ hasText: /^busy-/ })).toHaveCount(6);
      await expect(rows.first().getByTestId('agent-page-session-where')).toHaveText('live-now');

      const asked = await app.evaluate(() => {
        const g = (globalThis as unknown as { __x30: Captured }).__x30;
        const at = g.boxes.indexOf('Clear ended sessions?');
        return { boxes: g.boxes.filter((b) => b === 'Clear ended sessions?').length, message: g.messages[at] };
      });
      expect(asked).toEqual({ boxes: 1, message: 'Delete 34 ended sessions? This cannot be undone.' });
    } finally {
      await live.close();
    }
  });
});

/**
 * #727 — the Agent Read Log's Agent cell is a button, in the Tab order for the
 * active row only. Scrolled out, that row is unmounted: Tab brings it back.
 */
test('All activity: Tab brings a scrolled-out active call back and enters its button', async () => {
  test.setTimeout(120_000);
  assertBridgeBuiltOnCi();
  const mongo = await startMemoryServer();

  await withApp(async (app) => {
    const win = await app.firstWindow();
    await win.waitForLoadState('domcontentloaded');
    const { token, socketPath } = await enableAgentAccess(app, win, mongo);
    const agent = await connectAgent(socketPath, token, { name: 'tabber', version: '1.0' });
    try {
      for (let i = 0; i < 60; i++) await agent.client.callTool({ name: 'list_connections', arguments: {} });
    } finally {
      await agent.close();
      await agent.closed;
    }

    await win.getByRole('tablist', { name: 'Sidebar mode' }).getByRole('tab', { name: /Agents/ }).click();
    await win.getByText('All activity').first().click();
    const grid = win.getByRole('grid', { name: 'Agent calls' });
    const row = win.locator('#activity-row-1');
    await expect(row).toBeVisible();
    await grid.focus();
    await win.keyboard.press('ArrowDown');
    await expect(grid).toHaveAttribute('aria-activedescendant', 'activity-row-1');
    await grid.hover();
    await win.mouse.wheel(0, 20_000);
    await expect(row).toHaveCount(0);

    await win.keyboard.press('Tab');
    const button = row.getByRole('button', { name: /tabber/ });
    await expect(button).toBeFocused();
    await expect(button).toBeInViewport({ ratio: 1 });

    // #1134 — scrolled out again from under its own button: the grid keeps focus.
    await win.mouse.wheel(0, 20_000);
    await expect(row).toHaveCount(0);
    await expect(grid).toBeFocused();

    // #1137 — a session's Activity has no row buttons: one Tab leaves it, past its scrolling rows.
    await win.keyboard.press('Tab');
    await button.click();
    const session = win.getByRole('grid', { name: 'Agent calls' });
    await expect(session.getByRole('columnheader', { name: 'Agent' })).toHaveCount(0);
    await session.focus();
    await expect(session).toBeFocused();
    await win.keyboard.press('Tab');
    await expect(session).not.toBeFocused();
    await expect(session.getByRole('rowgroup')).not.toBeFocused();
  });
});
