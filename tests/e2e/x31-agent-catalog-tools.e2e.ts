import { test, expect } from '@playwright/test';
import { MongoClient } from 'mongodb';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { envelopeBody } from '../helpers/agentSocket';
import { assertBridgeBuiltOnCi, bridgeBinaryPresent } from '../helpers/bridgeBinary';
import { isCi } from '../helpers/ci';
import { baseConnInput, startMemoryServer, stopAllMemoryServers, withApp } from '../helpers/e2eApp';

test.afterAll(stopAllMemoryServers);

/**
 * X31 §5.2, end to end: a Note the user wrote in the app reaches an Agent
 * through the built bridge, inside the untrusted-data envelope. Main's native
 * dialogs are answered in main, as in the X27 spec; the bridge and the MCP
 * client are real. Skips where the bridge was not built, fails on CI.
 */
test.skip(!bridgeBinaryPresent() && !isCi(), 'the Agent Bridge is not built (no Rust toolchain: scripts/build-bridge.mjs only warned)');

const DB = 'x31_e2e';
const NOTE = 'x31-note-One row per order placed.';

type Atelier = {
  conn: { create: (i: unknown) => Promise<{ id: string }> };
  mongo: { connect: (id: string) => Promise<unknown> };
  notes: { set: (i: unknown) => Promise<unknown> };
  agentAccess: {
    requestEnable: () => Promise<{ enabled: boolean }>;
    connectClient: (i: unknown) => Promise<{ tokenId?: string }>;
    setShared: (i: unknown) => Promise<{ shared: boolean }>;
    getState: () => Promise<{ socketPath: string }>;
  };
};

test("an Agent's describe_collection through the built bridge returns the user's Note", async () => {
  test.setTimeout(120_000);
  assertBridgeBuiltOnCi();
  const mongo = await startMemoryServer();
  const seed = new MongoClient(mongo.server.getUri());
  await seed.connect();
  try {
    await seed.db(DB).collection('orders').insertMany([
      { _id: 1, amount: 10 },
      { _id: 2, amount: 20 },
    ] as never);
  } finally {
    await seed.close();
  }

  await withApp(async (app, userDataDir) => {
    const win = await app.firstWindow();
    await win.waitForLoadState('domcontentloaded');
    await app.evaluate(({ dialog, clipboard }) => {
      const g = globalThis as unknown as { __x31: { current: string } };
      g.__x31 = { current: '' };
      dialog.showMessageBox = (async (...args: unknown[]) => {
        const box = args[args.length - 1] as { title: string; buttons: string[] };
        const pick = (label: string) => box.buttons.indexOf(label);
        let response = 0;
        if (box.title === 'Turn on Agent Access?') response = pick('Turn on');
        else if (box.title === 'Share with Agents?') response = pick('Share');
        else if (box.title === 'Copy setup') response = pick('Copy setup');
        return { response, checkboxChecked: false };
      }) as typeof dialog.showMessageBox;
      clipboard.writeText = (async (text: string) => {
        g.__x31.current = text;
      }) as typeof clipboard.writeText;
      clipboard.readText = (async () => g.__x31.current) as typeof clipboard.readText;
      clipboard.clear = (() => {
        g.__x31.current = '';
      }) as typeof clipboard.clear;
    });

    const connectionId = await win.evaluate(
      async ({ input }) => {
        const api = (window as unknown as { atelier: Atelier }).atelier;
        const created = await api.conn.create(input);
        await api.mongo.connect(created.id);
        return created.id;
      },
      { input: { ...baseConnInput(mongo.host, mongo.port), name: 'X31 Target' } },
    );

    // The user writes the Note in the app: on the collection and on a field.
    await win.evaluate(
      async ({ connectionId, db, text }) => {
        const api = (window as unknown as { atelier: Atelier }).atelier;
        await api.notes.set({ owner: { connectionId }, dbName: db, collection: 'orders', field: '', text });
        await api.notes.set({ owner: { connectionId }, dbName: db, collection: 'orders', field: 'amount', text: 'Order total in cents.' });
      },
      { connectionId, db: DB, text: NOTE },
    );

    await win.evaluate(() => (window as unknown as { atelier: Atelier }).atelier.agentAccess.requestEnable());
    await win.evaluate(() => (window as unknown as { atelier: Atelier }).atelier.agentAccess.connectClient({ name: 'E2E Agent', client: 'claude-code' }));
    await win.evaluate((id) => (window as unknown as { atelier: Atelier }).atelier.agentAccess.setShared({ connectionId: id, shared: true }), connectionId);
    const clipboard = await app.evaluate(() => (globalThis as unknown as { __x31: { current: string } }).__x31.current);
    const server = (JSON.parse(clipboard) as { mcpServers: { latelier: { command: string; args: string[]; env: Record<string, string> } } }).mcpServers.latelier;
    const socketPath = await win.evaluate(async () => (await (window as unknown as { atelier: Atelier }).atelier.agentAccess.getState()).socketPath);

    const transport = new StdioClientTransport({
      command: server.command,
      args: server.args,
      env: {
        LATELIER_AGENT_TOKEN: server.env.LATELIER_AGENT_TOKEN!,
        LATELIER_AGENT_SOCKET: socketPath,
        HOME: userDataDir,
        USERPROFILE: userDataDir,
        APPDATA: userDataDir,
      },
      stderr: 'pipe',
    });
    const client = new Client({ name: 'x31-e2e', version: '1.0' });
    await client.connect(transport);
    const textOf = (r: { content?: unknown }) => (r.content as Array<{ text?: string }>)[0]?.text ?? '';
    try {
      const tools = (await client.listTools()).tools.map((t) => t.name);
      expect(tools).toEqual(expect.arrayContaining(['describe_database', 'describe_collection', 'search_catalog']));

      const described = await client.callTool({ name: 'describe_collection', arguments: { connectionId, database: DB, collection: 'orders' } });
      expect(described.isError).toBeUndefined();
      const text = textOf(described);
      const parsed = JSON.parse(envelopeBody(text)) as {
        note: { text: string };
        sample: { fields: Array<{ path: string; note?: { text: string } }> };
      };
      expect(parsed.note).toEqual({ text: NOTE });
      expect(parsed.sample.fields.find((f) => f.path === 'amount')?.note).toEqual({ text: 'Order total in cents.' });
      // The Note is data inside the envelope, never the app's own words outside it.
      expect(text.replace(envelopeBody(text), '')).not.toContain(NOTE);
      expect(text).not.toContain(String(mongo.port));
    } finally {
      await client.close();
    }
  });
});
