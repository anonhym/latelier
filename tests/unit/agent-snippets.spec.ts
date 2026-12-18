import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import {
  assignServerNames,
  claudeCodeCommandTemplate,
  configSnippet,
  shellQuotePath,
  slugOf,
  SNIPPET_CLIENTS,
  snippetLabel,
  snippetTemplates,
  TOKEN_PLACEHOLDER,
} from '../../electron/agent/snippets';
import { generateToken, TOKEN_RE } from '../../electron/agent/token';

const BRIDGE = "/Users/me/Library/Application Support/L'Atelier/bin/latelier-agent-bridge";
const WIN = "C:\\Users\\me\\AppData\\Local\\L'Atelier\\bin\\latelier-agent-bridge.exe";

/** What a real POSIX shell makes of a word: the proof a quoting claim holds. */
function shellWords(cmdTail: string): string[] {
  const out = execFileSync('/bin/sh', ['-c', `for a in ${cmdTail}; do printf '%s\\0' "$a"; done`], { encoding: 'utf8' });
  return out.split('\0').slice(0, -1);
}

describe('configSnippet', () => {
  const token = generateToken();

  it('offers the Claude Code command first, then the three JSON configurations, each with the name the confirm shows', () => {
    expect(SNIPPET_CLIENTS.map((c) => [c.client, c.label])).toEqual([
      ['claude-code-cli', 'Claude Code (command)'],
      ['claude-code', 'Claude Code (JSON)'],
      ['claude-desktop', 'Claude Desktop'],
      ['cursor', 'Cursor'],
    ]);
    expect(SNIPPET_CLIENTS.map((c) => snippetLabel(c.client))).toEqual(SNIPPET_CLIENTS.map((c) => c.label));
    expect(() => snippetLabel('vim' as never)).toThrow('unknown MCP client vim');
  });

  it('builds a template per client with the placeholder, never a token', () => {
    const templates = snippetTemplates(BRIDGE, 'darwin');
    expect(Object.keys(templates)).toEqual(['claude-code-cli', 'claude-code', 'claude-desktop', 'cursor']);
    for (const client of SNIPPET_CLIENTS.map((c) => c.client)) {
      expect(templates[client]).toBe(configSnippet(client, BRIDGE, TOKEN_PLACEHOLDER, 'darwin'));
    }
    expect(templates['claude-code-cli']).toBe(claudeCodeCommandTemplate(BRIDGE, 'darwin'));
    expect(JSON.parse(templates.cursor).mcpServers.latelier.env.LATELIER_AGENT_TOKEN).toBe('YOUR_TOKEN');
    expect(snippetTemplates(WIN, 'win32')['claude-code-cli']).toContain(`"${WIN}"`);
  });

  it('writes the bridge path, no args and the token in the environment', () => {
    const parsed = JSON.parse(configSnippet('cursor', BRIDGE, token, 'darwin'));
    expect(parsed).toEqual({
      mcpServers: { latelier: { command: BRIDGE, args: [], env: { LATELIER_AGENT_TOKEN: token } } },
    });
  });

  it('adds the stdio transport for Claude Code JSON only', () => {
    expect(JSON.parse(configSnippet('claude-code', BRIDGE, token, 'darwin')).mcpServers.latelier.type).toBe('stdio');
    expect(JSON.parse(configSnippet('claude-desktop', BRIDGE, token, 'darwin')).mcpServers.latelier).not.toHaveProperty('type');
    expect(JSON.parse(configSnippet('cursor', BRIDGE, token, 'darwin')).mcpServers.latelier).not.toHaveProperty('type');
  });

  it('is pretty-printed JSON with two-space indents', () => {
    const text = configSnippet('cursor', BRIDGE, token, 'darwin');
    expect(text.startsWith('{\n  "mcpServers": {\n    "latelier": {')).toBe(true);
  });

  it('escapes a Windows path so the JSON still parses back to it', () => {
    expect(JSON.parse(configSnippet('claude-desktop', WIN, token, 'win32')).mcpServers.latelier.command).toBe(WIN);
  });

  it.each(['', 'has space', 'quote"inject', 'line\nbreak', 'ünï', 'a'.repeat(257)])(
    'refuses to write a configuration for the malformed token %j',
    (bad) => {
      expect(() => configSnippet('cursor', BRIDGE, bad, 'darwin')).toThrow('malformed Agent Token');
      expect(() => configSnippet('claude-code-cli', BRIDGE, bad, 'darwin')).toThrow('malformed Agent Token');
    },
  );

  it('never puts the token anywhere but the environment value', () => {
    expect(configSnippet('claude-code', BRIDGE, token, 'darwin').split(token)).toHaveLength(2);
    expect(configSnippet('claude-code-cli', BRIDGE, token, 'darwin').split(token)).toHaveLength(2);
  });
});

describe('the Claude Code command', () => {
  const token = generateToken();

  it('names the server before -e, scopes it to the user, and ends with the quoted bridge path', () => {
    expect(configSnippet('claude-code-cli', BRIDGE, token, 'darwin')).toBe(
      `claude mcp add latelier --scope user -e LATELIER_AGENT_TOKEN=${token} -- "${BRIDGE}"`,
    );
  });

  it('a POSIX shell reads it as exactly the words claude mcp add expects', () => {
    const cmd = configSnippet('claude-code-cli', BRIDGE, token, 'linux');
    expect(shellWords(cmd)).toEqual(['claude', 'mcp', 'add', 'latelier', '--scope', 'user', '-e', `LATELIER_AGENT_TOKEN=${token}`, '--', BRIDGE]);
  });

  it('double-quotes the Windows path without escaping its backslashes', () => {
    expect(configSnippet('claude-code-cli', WIN, token, 'win32')).toBe(
      `claude mcp add latelier --scope user -e LATELIER_AGENT_TOKEN=${token} -- "${WIN}"`,
    );
  });

  it('the Settings template carries the placeholder and never a token', () => {
    expect(TOKEN_RE.test(TOKEN_PLACEHOLDER)).toBe(true);
    expect(claudeCodeCommandTemplate(BRIDGE, 'darwin')).toBe(
      `claude mcp add latelier --scope user -e LATELIER_AGENT_TOKEN=YOUR_TOKEN -- "${BRIDGE}"`,
    );
  });
});

describe('shellQuotePath', () => {
  it('leaves a path of plain characters bare', () => {
    expect(shellQuotePath('/home/me/.local/share/latelier/bin/latelier-agent-bridge', 'linux')).toBe(
      '/home/me/.local/share/latelier/bin/latelier-agent-bridge',
    );
  });

  it('quotes a path with a space or an apostrophe', () => {
    expect(shellQuotePath('/a b/c', 'darwin')).toBe('"/a b/c"');
    expect(shellQuotePath("/a'b", 'darwin')).toBe('"/a\'b"');
  });

  it('escapes the four characters a shell expands inside double quotes', () => {
    expect(shellQuotePath('/a\\b"c$d`e', 'linux')).toBe('"/a\\\\b\\"c\\$d\\`e"');
  });

  it.each([
    BRIDGE,
    '/home/me/.local/share/L\'Atelier/bin/latelier-agent-bridge',
    '/tmp/$HOME/`id`/a"b\\c d',
    '/tmp/*?[x]~/{a,b};&|<>()!#',
    '/plain/path',
  ])('a POSIX shell reads %j back as the same single word', (path) => {
    expect(shellWords(shellQuotePath(path, 'linux'))).toEqual([path]);
  });

  it('always double-quotes on Windows', () => {
    expect(shellQuotePath('C:\\plain', 'win32')).toBe('"C:\\plain"');
    expect(shellQuotePath(WIN, 'win32')).toBe(`"${WIN}"`);
  });
});

describe('MCP server names', () => {
  const token = generateToken();
  const agent = (id: string, name: string, createdAt: string) => ({ id, name, createdAt });
  const NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;

  it('gives one Agent the name latelier', () => {
    const names = assignServerNames([agent('a', 'Work laptop', '2026-11-01T00:00:00.000Z')]);
    expect(names.get('a')).toBe('latelier');
  });

  it('keeps latelier for the oldest and names the others after themselves', () => {
    const names = assignServerNames([
      agent('b', 'Cursor on the Mac Mini', '2026-11-02T00:00:00.000Z'),
      agent('a', 'Work laptop', '2026-11-01T00:00:00.000Z'),
    ]);
    expect(names.get('a')).toBe('latelier');
    expect(names.get('b')).toBe('latelier-cursor-on-the-mac-mini');
  });

  it('numbers Agents whose names slug the same, and never reuses latelier', () => {
    const names = assignServerNames([
      agent('a', 'first', '2026-11-01T00:00:00.000Z'),
      agent('b', 'Work Laptop', '2026-11-02T00:00:00.000Z'),
      agent('c', 'work-laptop!', '2026-11-03T00:00:00.000Z'),
      agent('d', 'WORK  LAPTOP', '2026-11-04T00:00:00.000Z'),
    ]);
    expect([...names.values()]).toEqual(['latelier', 'latelier-work-laptop', 'latelier-work-laptop-2', 'latelier-work-laptop-3']);
  });

  it('is stable when two Agents share a creation time: the id breaks the tie', () => {
    const at = '2026-11-01T00:00:00.000Z';
    const one = assignServerNames([agent('b', 'x', at), agent('a', 'y', at)]);
    const two = assignServerNames([agent('a', 'y', at), agent('b', 'x', at)]);
    expect(one).toEqual(two);
    expect(one.get('a')).toBe('latelier');
  });

  it('falls back to the start of the id when a name leaves no slug (non-ASCII, symbols)', () => {
    const names = assignServerNames([
      agent('a', 'first', '2026-11-01T00:00:00.000Z'),
      agent('1234abcd-0000-4000-8000-000000000000', 'ラップトップ', '2026-11-02T00:00:00.000Z'),
      agent('ffff9999-0000-4000-8000-000000000000', '---', '2026-11-03T00:00:00.000Z'),
    ]);
    expect(names.get('1234abcd-0000-4000-8000-000000000000')).toBe('latelier-1234abcd');
    expect(names.get('ffff9999-0000-4000-8000-000000000000')).toBe('latelier-ffff9999');
  });

  it('keeps a stored name, and a new Agent avoids every stored name of a live Agent', () => {
    const agents = [
      agent('b', 'Mac Mini', '2026-11-02T00:00:00.000Z'),
      agent('c', 'Mac Mini', '2026-11-03T00:00:00.000Z'),
    ];
    // The oldest Agent was revoked: b keeps the name it was given, and latelier is free again for a new one.
    const names = assignServerNames(agents, { b: 'latelier-mac-mini' });
    expect(names.get('b')).toBe('latelier-mac-mini');
    expect(names.get('c')).toBe('latelier');
    // While a live Agent holds latelier, a new one never takes it, nor any other stored name.
    const held = assignServerNames(agents, { b: 'latelier' });
    expect(held.get('c')).toBe('latelier-mac-mini');
    expect(assignServerNames(agents, { b: 'latelier', c: 'latelier-x' }).get('c')).toBe('latelier-x');
    expect(assignServerNames([agent('z', 'Mac Mini', '2026-11-04T00:00:00.000Z'), ...agents], { b: 'latelier', c: 'latelier-mac-mini' }).get('z')).toBe('latelier-mac-mini-2');
  });

  it('with nothing stored, one existing Agent resolves to latelier', () => {
    expect(assignServerNames([agent('a', 'Anything', '2026-11-01T00:00:00.000Z')], {}).get('a')).toBe('latelier');
  });

  it('slugs by folding runs, trimming dashes and cutting at 40 characters', () => {
    expect(slugOf("  Mac's  M4 -- Pro  ")).toBe('mac-s-m4-pro');
    expect(slugOf('Café')).toBe('caf');
    expect(slugOf('a'.repeat(60))).toBe('a'.repeat(40));
    // A cut that lands on a separator leaves no trailing dash.
    expect(slugOf(`${'a'.repeat(39)} b`)).toBe('a'.repeat(39));
    // The edges of each class are in, and the characters next to them are out.
    expect(slugOf('az09')).toBe('az09');
    expect(slugOf('`a{z/0:9@')).toBe('a-z-0-9');
    expect(slugOf('日本語')).toBe('');
    expect(slugOf('')).toBe('');
  });

  it('every name is one the CLI and a JSON key accept', () => {
    const agents = [
      agent('a', 'x', '2026-11-01T00:00:00.000Z'),
      agent('b', 'a'.repeat(64), '2026-11-02T00:00:00.000Z'),
      agent('c', 'Zoë ☃ <script>"; rm -rf', '2026-11-03T00:00:00.000Z'),
      agent('d', '', '2026-11-04T00:00:00.000Z'),
    ];
    for (const name of assignServerNames(agents).values()) expect(name).toMatch(NAME_RE);
  });

  it('the command and the JSON entry carry the derived name; no name means latelier', () => {
    expect(configSnippet('claude-code-cli', BRIDGE, token, 'darwin', 'latelier-work-laptop')).toContain('claude mcp add latelier-work-laptop --scope user');
    const json = JSON.parse(configSnippet('cursor', BRIDGE, token, 'darwin', 'latelier-work-laptop'));
    expect(Object.keys(json.mcpServers)).toEqual(['latelier-work-laptop']);
    expect(Object.keys(JSON.parse(configSnippet('cursor', BRIDGE, token, 'darwin')).mcpServers)).toEqual(['latelier']);
    expect(snippetTemplates(BRIDGE, 'darwin', 'latelier-x')['claude-code-cli']).toContain('claude mcp add latelier-x ');
    expect(claudeCodeCommandTemplate(BRIDGE, 'darwin', 'latelier-x')).toContain('claude mcp add latelier-x ');
  });
});
