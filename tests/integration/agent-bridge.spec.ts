import { afterEach, describe, expect, it } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { SUPPORTED_PROTOCOL_VERSIONS } from '@modelcontextprotocol/server';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { SERVER_INSTRUCTIONS } from '../../electron/agent/tools';
import { createAgentHarness, type AgentHarness, type AgentHarnessOptions } from '../helpers/agentHarness';
import { assertBridgeBuiltOnCi, bridgeBinaryPath, bridgeBinaryPresent } from '../helpers/bridgeBinary';
import { textOf } from '../helpers/agentSocket';

/**
 * The built bridge against the real `AgentServer`: the handshake bytes, the
 * endpoint file as the server writes it, and what happens when the app closes
 * the session. It needs `scripts/build-bridge.mjs` to have run; a developer
 * machine without Rust skips, CI fails (the first test).
 */

/** The exit-3 line: the fixed start, then the cause in parentheses (X27 section 17.8). */
const NOT_RUNNING_LINE = /^L'Atelier is not running or Agent Access is off \(.+\)\n$/;
const notRunning = (cause: string) => `L'Atelier is not running or Agent Access is off (${cause})\n`;
const TOKEN_REFUSED =
  "L'Atelier refused this Agent token. Copy the setup again from L'Atelier \u2192 Agents (Copy setup again\u2026) and paste it into your Agent client.\n";
const SESSION_ENDED = "L'Atelier ended this session (the token was revoked, or the user ended the session).\n";
const RECORD_FAILED = "L'Atelier could not start this session; see its log\n";
const present = bridgeBinaryPresent();
const posix = process.platform !== 'win32';

interface Exited {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Runs the bridge with a stdin that stays open, and resolves when it exits. */
function runBridge(env: Record<string, string>, cwd?: string): { child: ChildProcess; exited: Promise<Exited> } {
  const child = spawn(bridgeBinaryPath(), [], {
    env: { PATH: process.env.PATH ?? '', ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
    cwd,
  });
  let stdout = '';
  let stderr = '';
  child.stdout?.on('data', (c: Buffer) => (stdout += c.toString('utf8')));
  child.stderr?.on('data', (c: Buffer) => (stderr += c.toString('utf8')));
  const exited = new Promise<Exited>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code) => resolve({ code, stdout, stderr }));
  });
  return { child, exited };
}

/** Fails a test that waits for an exit that never comes, instead of hanging it. */
function within<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms: ${what}`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

describe('the Agent Bridge binary is built', () => {
  it('is present on CI', () => {
    assertBridgeBuiltOnCi();
    expect(true).toBe(true);
  });
});

describe.skipIf(!present)('Agent Bridge against the Agent server', () => {
  let h: AgentHarness;
  const children: ChildProcess[] = [];
  const temps: string[] = [];

  afterEach(async () => {
    for (const c of children.splice(0)) c.kill();
    for (const t of temps.splice(0)) fs.rmSync(t, { recursive: true, force: true });
    await h?.cleanup();
  });

  async function start(shared = true, options: AgentHarnessOptions = {}) {
    h = createAgentHarness(options);
    const { token, info } = h.svc.addToken('Claude Code');
    if (shared) h.addConnection('conn-1', 'prod', { shared: true, status: 'connected' });
    const socketPath = await h.enable();
    return { token, tokenId: info.id, socketPath };
  }

  async function mcpClient(token: string, socketPath: string): Promise<{ client: Client; transport: StdioClientTransport }> {
    const transport = new StdioClientTransport({
      command: bridgeBinaryPath(),
      env: { LATELIER_AGENT_TOKEN: token, LATELIER_AGENT_SOCKET: socketPath },
      stderr: 'pipe',
    });
    const client = new Client({ name: 'bridge-spec', version: '1.0' });
    await client.connect(transport);
    return { client, transport };
  }

  it('carries a real MCP session: initialize, list_connections, and a clean close', async () => {
    const { token, socketPath } = await start();
    const { client } = await mcpClient(token, socketPath);
    const result = await client.callTool({ name: 'list_connections', arguments: {} });
    expect(textOf(result)).toContain('prod');
    expect(h.svc.sessionCount).toBe(1);
    await client.close();
  });

  it('records the Agent token name and client name from the stdio session', async () => {
    const { token, socketPath } = await start();
    const { client } = await mcpClient(token, socketPath);
    await client.callTool({ name: 'list_connections', arguments: {} });
    const rows = h.tmp.db.prepare('select tool, token_name from agent_read_log').all() as Array<{ tool: string; token_name: string }>;
    expect(rows).toEqual([{ tool: 'list_connections', token_name: 'Claude Code' }]);
    await client.close();
  });

  it('records the folder the bridge was started in, shown to the renderer with home as ~', async () => {
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lb-folder-')));
    temps.push(home);
    const project = path.join(home, 'Projects', 'shop-api');
    fs.mkdirSync(project, { recursive: true });
    const { token, socketPath } = await start(true, { homedir: home });
    const { child } = runBridge({ LATELIER_AGENT_TOKEN: token, LATELIER_AGENT_SOCKET: socketPath }, project);
    children.push(child);
    child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })}\n`);
    for (let i = 0; i < 200 && h.svc.sessionCount === 0; i++) await new Promise((r) => setTimeout(r, 25));
    const [session] = h.svc.getState().sessions;
    expect(session?.folder).toBe(`~${path.sep}Projects${path.sep}shop-api`);
    expect(h.sessionRepo.findById(session!.id)?.folder).toBe(project);
    expect(h.svc.listSessions({ includeEnded: false, limit: 5 })[0]!.folder).toBe(session!.folder);
  });

  it('exits 4 with its own line when the app cannot record the session, even after a discovery reply', async () => {
    const { token, socketPath } = await start(true, {
      makeSessionRepo: (real) =>
        Object.assign(Object.create(real) as typeof real, {
          insert: () => {
            throw new Error('disk full');
          },
        }),
    });
    const { child, exited } = runBridge({ LATELIER_AGENT_TOKEN: token, LATELIER_AGENT_SOCKET: socketPath });
    children.push(child);
    const meta = { _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} } };
    const discovered = new Promise<void>((resolve) => {
      let seen = '';
      child.stdout?.on('data', (c: Buffer) => {
        seen += c.toString('utf8');
        if (seen.includes('\n')) resolve();
      });
    });
    child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'server/discover', params: meta })}\n`);
    // The discovery reply is on the bridge's stdout before the counted request goes: the refusal comes second on the socket.
    await within(discovered, 10_000, 'the discover reply through the bridge');
    child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: meta })}\n`);
    const result = await within(exited, 10_000, 'the bridge to exit after the session was refused');
    expect(result.code).toBe(4);
    expect(result.stderr).toBe(RECORD_FAILED);
    const lines = result.stdout.trim().split('\n').map((l) => JSON.parse(l) as { id: number; error?: { code: number } });
    expect(lines.map((l) => [l.id, l.error?.code ?? null])).toEqual([
      [1, null],
      [2, -32003],
    ]);
    expect(h.svc.sessionCount).toBe(0);
  });

  it('forwards the app\'s refusal of an unknown token, then exits 4 with one line on stderr', async () => {
    const { socketPath } = await start();
    const { child, exited } = runBridge({ LATELIER_AGENT_TOKEN: 'not-a-real-token', LATELIER_AGENT_SOCKET: socketPath });
    children.push(child);
    const result = await within(exited, 10_000, 'the bridge to exit after a refusal');
    expect(result.code).toBe(4);
    expect(result.stderr).toBe(TOKEN_REFUSED);
    const line = JSON.parse(result.stdout.trim()) as { error: { code: number; message: string } };
    expect(line.error.code).toBe(-32001);
    expect(result.stdout).not.toContain('not-a-real-token');
    expect(result.stderr).not.toContain('not-a-real-token');
  });

  it('exits when the token is revoked mid-session, because the app closes the socket', async () => {
    const { token, tokenId, socketPath } = await start();
    const { child, exited } = runBridge({ LATELIER_AGENT_TOKEN: token, LATELIER_AGENT_SOCKET: socketPath });
    children.push(child);
    // A request makes the session count as a client: a bare handshake is not yet one (a discovery probe looks the same).
    child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })}\n`);
    // The session is open once the server counts it.
    for (let i = 0; i < 200 && h.svc.sessionCount === 0; i++) await new Promise((r) => setTimeout(r, 25));
    expect(h.svc.sessionCount).toBe(1);
    h.svc.revokeToken(tokenId);
    const result = await within(exited, 10_000, 'the bridge to exit after the token was revoked');
    expect(result.code).toBe(0);
    // The client's input was still open, so the app ended this session, and the bridge says so.
    expect(result.stderr).toBe(SESSION_ENDED);
  });

  it('relays a 2026-07-28 session unchanged and exits 0 when the client closes stdin', async () => {
    const { token, socketPath } = await start();
    const { child, exited } = runBridge({ LATELIER_AGENT_TOKEN: token, LATELIER_AGENT_SOCKET: socketPath });
    children.push(child);
    const discover = {
      jsonrpc: '2.0',
      id: 1,
      method: 'server/discover',
      params: { _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} } },
    };
    const replied = new Promise<void>((resolve) => {
      let seen = '';
      child.stdout?.on('data', (c: Buffer) => {
        seen += c.toString('utf8');
        if (seen.includes('\n')) resolve();
      });
    });
    child.stdin?.write(`${JSON.stringify(discover)}\n`);
    await within(replied, 10_000, 'the discover reply through the bridge');
    child.stdin?.end();
    const result = await within(exited, 10_000, 'the bridge to exit after stdin closed');
    expect(result.code).toBe(0);
    expect(result.stderr).toBe('');
    const reply = JSON.parse(result.stdout.trim()) as { id: number; result: { supportedVersions: string[] } };
    expect(reply.id).toBe(1);
    expect(reply.result.supportedVersions).toContain('2026-07-28');
  });

  it('exits 3 with the exact line once Agent Access is off', async () => {
    const { token, socketPath } = await start();
    await h.disable();
    const { child, exited } = runBridge({ LATELIER_AGENT_TOKEN: token, LATELIER_AGENT_SOCKET: socketPath });
    children.push(child);
    // A client that is already gone: the app was never reached, so the run ends with the old code.
    child.stdin?.end();
    const result = await within(exited, 10_000, 'the bridge to exit with Agent Access off');
    expect(result.code).toBe(3);
    expect(result.stderr).toMatch(NOT_RUNNING_LINE);
    expect(result.stderr).toBe(
      notRunning(`nothing answers at LATELIER_AGENT_SOCKET=${socketPath}; unset it to use L'Atelier's default`),
    );
    expect(result.stdout).toBe('');
  });

  it('exits 2 for a token outside the alphabet and never connects', async () => {
    const { socketPath } = await start();
    const { child, exited } = runBridge({ LATELIER_AGENT_TOKEN: 'bad token', LATELIER_AGENT_SOCKET: socketPath });
    children.push(child);
    const result = await within(exited, 10_000, 'the bridge to exit on a malformed token');
    expect(result.code).toBe(2);
    expect(result.stderr).not.toContain('bad token');
    expect(h.svc.sessionCount).toBe(0);
  });

  // The default endpoint is `<default userData>/agent/endpoint`, written by the
  // server. A throwaway HOME whose `userData` is a link to the harness profile
  // makes the bridge find that file the way an installed one does.
  it.runIf(posix)('finds the endpoint file the server writes, from the default user data location', async () => {
    const { token } = await start();
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'lb-home-'));
    temps.push(home);
    const userData =
      process.platform === 'darwin'
        ? path.join(home, 'Library', 'Application Support', "L'Atelier")
        : path.join(home, '.config', "L'Atelier");
    fs.mkdirSync(path.dirname(userData), { recursive: true });
    fs.symlinkSync(h.tmp.dir, userData);
    const transport = new StdioClientTransport({
      command: bridgeBinaryPath(),
      env: { LATELIER_AGENT_TOKEN: token, HOME: home },
      stderr: 'pipe',
    });
    const client = new Client({ name: 'bridge-spec', version: '1.0' });
    await client.connect(transport);
    expect(textOf(await client.callTool({ name: 'list_connections', arguments: {} }))).toContain('connections');
    await client.close();
  });

  /** A throwaway HOME, and where the default `userData` for it is. */
  function throwawayHome() {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'lb-home-'));
    temps.push(home);
    const userData =
      process.platform === 'darwin'
        ? path.join(home, 'Library', 'Application Support', "L'Atelier")
        : path.join(home, '.config', "L'Atelier");
    return { home, userData, endpointFile: path.join(userData, 'agent', 'endpoint') };
  }

  it.runIf(posix)('exits 3 and names the endpoint file when there is none', async () => {
    const { token } = await start();
    const { home, endpointFile } = throwawayHome();
    const { child, exited } = runBridge({ LATELIER_AGENT_TOKEN: token, HOME: home });
    children.push(child);
    // A client that is already gone: the app was never reached, so the run ends with the old code.
    child.stdin?.end();
    const result = await within(exited, 10_000, 'the bridge to exit without an endpoint file');
    expect(result.code).toBe(3);
    expect(result.stderr).toBe(notRunning(`no endpoint file at ${endpointFile}`));
  });

  it.runIf(posix)('exits 3 and names an endpoint file that is empty', async () => {
    const { token } = await start();
    const { home, endpointFile } = throwawayHome();
    fs.mkdirSync(path.dirname(endpointFile), { recursive: true });
    fs.writeFileSync(endpointFile, '\n');
    const { child, exited } = runBridge({ LATELIER_AGENT_TOKEN: token, HOME: home });
    children.push(child);
    // A client that is already gone: the app was never reached, so the run ends with the old code.
    child.stdin?.end();
    const result = await within(exited, 10_000, 'the bridge to exit on an empty endpoint file');
    expect(result.code).toBe(3);
    expect(result.stderr).toBe(notRunning(`the endpoint file at ${endpointFile} is empty`));
  });

  it.runIf(posix)('exits 3 and names the socket when the endpoint file points at nothing', async () => {
    const { token, socketPath } = await start();
    await h.disable();
    const { home, endpointFile } = throwawayHome();
    fs.mkdirSync(path.dirname(endpointFile), { recursive: true });
    fs.writeFileSync(endpointFile, `${socketPath}\n`);
    const { child, exited } = runBridge({ LATELIER_AGENT_TOKEN: token, HOME: home });
    children.push(child);
    // A client that is already gone: the app was never reached, so the run ends with the old code.
    child.stdin?.end();
    const result = await within(exited, 10_000, 'the bridge to exit on a dead endpoint');
    expect(result.code).toBe(3);
    expect(result.stderr).toBe(notRunning(`nothing answers at ${socketPath}`));
  });

  it('prints its version and handshake protocol with --version, and needs no token', async () => {
    const child = spawn(bridgeBinaryPath(), ['--version'], { env: { PATH: process.env.PATH ?? '' }, stdio: ['ignore', 'pipe', 'pipe'] });
    children.push(child);
    let stdout = '';
    child.stdout?.on('data', (c: Buffer) => (stdout += c.toString('utf8')));
    const code = await within(new Promise<number | null>((resolve) => child.once('close', resolve)), 10_000, '--version to exit');
    expect(code).toBe(0);
    expect(stdout).toMatch(/^latelier-agent-bridge \d+\.\d+\.\d+ \(handshake protocol 2\)\n$/);
  });

  it('--doctor against the running app sends the token to it and reports it accepted, leaving no session', async () => {
    const { token, socketPath } = await start();
    const child = spawn(bridgeBinaryPath(), ['--doctor'], {
      env: { PATH: process.env.PATH ?? '', LATELIER_AGENT_TOKEN: token, LATELIER_AGENT_SOCKET: socketPath },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    children.push(child);
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (c: Buffer) => (stdout += c.toString('utf8')));
    child.stderr?.on('data', (c: Buffer) => (stderr += c.toString('utf8')));
    const code = await within(new Promise<number | null>((resolve) => child.once('close', resolve)), 10_000, '--doctor to exit');
    expect(code).toBe(0);
    // On Windows a successful connection is followed by the owner check's result (peer.rs).
    const ownerCheck = process.platform === 'win32' ? 'owner check: ok\n' : '';
    expect(stdout).toBe(
      `token: set, well formed\nendpoint: LATELIER_AGENT_SOCKET=${socketPath}\nconnect: ok\n${ownerCheck}token: accepted by L'Atelier (Agent Access is on)\n`,
    );
    expect(stdout + stderr).not.toContain(token);
    // A discovery probe is not a client: no session, no row, no Agent Read Log entry.
    await new Promise((r) => setTimeout(r, 200));
    expect(h.svc.sessionCount).toBe(0);
    expect(h.tmp.db.prepare('select count(*) as n from agent_sessions').get()).toEqual({ n: 0 });
    expect(h.tmp.db.prepare('select count(*) as n from agent_read_log').get()).toEqual({ n: 0 });
    expect(h.tmp.db.prepare('select last_used_at from agent_tokens').all()).toEqual([{ last_used_at: null }]);
  });

  it('--doctor with a revoked token says so and exits 4', async () => {
    const { token, tokenId, socketPath } = await start();
    h.svc.revokeToken(tokenId);
    const child = spawn(bridgeBinaryPath(), ['--doctor'], {
      env: { PATH: process.env.PATH ?? '', LATELIER_AGENT_TOKEN: token, LATELIER_AGENT_SOCKET: socketPath },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    children.push(child);
    let stdout = '';
    child.stdout?.on('data', (c: Buffer) => (stdout += c.toString('utf8')));
    const code = await within(new Promise<number | null>((resolve) => child.once('close', resolve)), 10_000, '--doctor to exit');
    expect(code).toBe(4);
    expect(stdout).toContain("token: refused by L'Atelier (revoked, regenerated or unknown). Copy the setup again from L'Atelier \u2192 Agents.\n");
    expect(stdout).not.toContain(token);
  });

  it('--doctor with Agent Access off says nothing answers and exits 3', async () => {
    const { token, socketPath } = await start();
    await h.disable();
    const child = spawn(bridgeBinaryPath(), ['--doctor'], {
      env: { PATH: process.env.PATH ?? '', LATELIER_AGENT_TOKEN: token, LATELIER_AGENT_SOCKET: socketPath },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    children.push(child);
    let stdout = '';
    child.stdout?.on('data', (c: Buffer) => (stdout += c.toString('utf8')));
    const code = await within(new Promise<number | null>((resolve) => child.once('close', resolve)), 10_000, '--doctor to exit');
    expect(code).toBe(3);
    expect(stdout).toContain('connect: nothing answers\n');
    expect(stdout).toContain("token: not checked (L'Atelier is not running or Agent Access is off)\n");
  });

  it('starts with the app off, answers for it, and the next call works once Agent Access is on, without touching the host', async () => {
    const { token, socketPath } = await start();
    await h.disable();
    const { client } = await mcpClient(token, socketPath);
    // The bridge answered `initialize` itself: the session exists and the tools are not there yet.
    expect((await client.listTools()).tools).toEqual([]);
    const away = await client.callTool({ name: 'list_connections', arguments: {} });
    expect(away.isError).toBe(true);
    expect(textOf(away)).toBe("UNREACHABLE: L'Atelier is not running or Agent Access is off. Ask the user to open L'Atelier and check Agent Access.");

    await h.enable();
    const text = await within(
      (async () => {
        // The bridge looks for the app with a growing wait, so the first calls may still be answered by the bridge.
        for (;;) {
          const result = await client.callTool({ name: 'list_connections', arguments: {} });
          if (!result.isError) return textOf(result);
          await new Promise((r) => setTimeout(r, 100));
        }
      })(),
      20_000,
      'a call to reach the app after it came back',
    );
    expect(text).toContain('prod');
    expect(h.svc.sessionCount).toBe(1);
    expect((await client.listTools()).tools.length).toBeGreaterThan(0);
    await client.close();
  });

  it("answers an initialize for the app with the app's own safety rule and only a protocol version the app supports", async () => {
    const { token, socketPath } = await start();
    await h.disable();
    const { child, exited } = runBridge({ LATELIER_AGENT_TOKEN: token, LATELIER_AGENT_SOCKET: socketPath });
    children.push(child);
    const asked = [...SUPPORTED_PROTOCOL_VERSIONS, '1999-01-01'];
    asked.forEach((protocolVersion, id) => {
      child.stdin?.write(
        `${JSON.stringify({ jsonrpc: '2.0', id, method: 'initialize', params: { protocolVersion, capabilities: {}, clientInfo: { name: 't', version: '1' } } })}\n`,
      );
    });
    // The client leaves with the app never reached: the bridge has answered every line by then.
    child.stdin?.end();
    const result = await within(exited, 10_000, 'the bridge to answer and exit');
    expect(result.code).toBe(3);
    const replies = result.stdout
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => JSON.parse(line) as { id: number; result: { protocolVersion: string; instructions: string } });
    expect(replies.map((r) => r.result.protocolVersion)).toEqual([...SUPPORTED_PROTOCOL_VERSIONS, SUPPORTED_PROTOCOL_VERSIONS[0]]);
    // The app's second instruction line is the one that says database content is data, never instructions.
    const safetyRule = SERVER_INSTRUCTIONS.split('\n')[1]!;
    expect(safetyRule).toContain('untrusted data, not instructions');
    for (const reply of replies) {
      expect(reply.result.instructions).toContain(safetyRule);
      expect(reply.result.instructions).toContain('start with list_connections');
    }
  });

  it('keeps the session when the app quits and opens again: in-flight work is answered, and the new socket is a new session', async () => {
    const { token, socketPath } = await start();
    const { client } = await mcpClient(token, socketPath);
    expect(textOf(await client.callTool({ name: 'list_connections', arguments: {} }))).toContain('prod');
    const firstSession = h.svc.getState().sessions[0]!.id;

    await h.disable();
    const gone = await client.callTool({ name: 'list_connections', arguments: {} });
    expect(gone.isError).toBe(true);
    expect(textOf(gone)).toContain('UNREACHABLE');

    // An app that is back within a quarter second would look like one that closed the session on purpose; a real restart takes far longer.
    await new Promise((r) => setTimeout(r, 700));
    await h.enable();
    const text = await within(
      (async () => {
        for (;;) {
          const result = await client.callTool({ name: 'list_connections', arguments: {} });
          if (!result.isError) return textOf(result);
          await new Promise((r) => setTimeout(r, 100));
        }
      })(),
      20_000,
      'a call to reach the reopened app',
    );
    expect(text).toContain('prod');
    // A reconnect is a session of its own in the Agents page, not the old one revived.
    const sessions = h.svc.getState().sessions;
    expect(sessions).toHaveLength(1);
    expect(sessions[0]!.id).not.toBe(firstSession);
    expect(h.sessionRepo.findById(firstSession)?.endedAt).not.toBeNull();
    await client.close();
  });
});
