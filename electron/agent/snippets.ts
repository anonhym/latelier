import type { SnippetClient } from '@shared/types';
import { TOKEN_RE } from './token.ts';

export type { SnippetClient };

/** The MCP server name the first Agent registers, and the prefix of every later Agent's. */
export const MCP_SERVER_NAME = 'latelier';

/** What stands for the slug in a setup shown before the Agent has a name: it is derived from the name typed. */
export const NEW_AGENT_SLUG = 'AGENT_NAME';

/** Longest slug a derived server name carries after `latelier-`. */
const SLUG_MAX = 40;

/**
 * The Agent's name as a server-name slug: lowercase ASCII letters and digits,
 * with every run of anything else folded to one `-`, trimmed of `-`. A loop,
 * not a regex with a nested quantifier, since the name is typed by a user.
 */
export function slugOf(agentName: string): string {
  let out = '';
  for (const ch of agentName.toLowerCase()) {
    const plain = (ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9');
    if (plain) out += ch;
    else if (!out.endsWith('-')) out += '-';
  }
  let cut = out.slice(0, SLUG_MAX);
  while (cut.startsWith('-')) cut = cut.slice(1);
  while (cut.endsWith('-')) cut = cut.slice(0, -1);
  return cut;
}

/** What names an Agent for its server: the id, the name it shows and when it was made. */
export interface ServerNameAgent {
  id: string;
  name: string;
  createdAt: string;
}

/**
 * The MCP server name of each Agent. `claude mcp add` refuses a name that
 * already exists in its scope, so a second Agent on one machine needs its own.
 * A name is fixed at an Agent's first copy and then kept (`stored`): a
 * setup already pasted must keep matching what the app says to check or
 * remove. An Agent with none yet takes `latelier` when no live Agent holds it,
 * else `latelier-<slug>` (the first characters of its id when its name leaves
 * no slug), with `-2`, `-3` and so on past every name a live Agent holds.
 * Agents are taken oldest first, so on a first run with nothing stored the
 * oldest keeps `latelier`. Names stay inside letters, digits, `-` and `_`.
 */
export function assignServerNames(
  agents: ReadonlyArray<ServerNameAgent>,
  stored: Readonly<Record<string, string>> = {},
): Map<string, string> {
  const ordered = [...agents].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  const out = new Map<string, string>();
  const taken = new Set<string>();
  for (const agent of ordered) {
    const keep = Object.hasOwn(stored, agent.id) ? stored[agent.id] : undefined;
    if (keep !== undefined) {
      out.set(agent.id, keep);
      taken.add(keep);
    }
  }
  for (const agent of ordered) {
    if (out.has(agent.id)) continue;
    let name = MCP_SERVER_NAME;
    if (taken.has(name)) {
      const slug = slugOf(agent.name) || agent.id.replace(/[^A-Za-z0-9]/g, '').slice(0, 8);
      const base = `${MCP_SERVER_NAME}-${slug}`;
      name = base;
      for (let n = 2; taken.has(name); n += 1) name = `${base}-${n}`;
    }
    taken.add(name);
    out.set(agent.id, name);
  }
  return out;
}

/** The token placeholder in the command Settings shows. Inside the token class, so it never reads as shell syntax. */
export const TOKEN_PLACEHOLDER = 'YOUR_TOKEN';

/** Every client a setup can be copied for, in the order Settings offers them, with the name main's confirm shows. */
export const SNIPPET_CLIENTS: ReadonlyArray<{ client: SnippetClient; label: string }> = [
  { client: 'claude-code-cli', label: 'Claude Code (command)' },
  { client: 'claude-code', label: 'Claude Code (JSON)' },
  { client: 'claude-desktop', label: 'Claude Desktop' },
  { client: 'cursor', label: 'Cursor' },
];

/** The client's name as main's confirm shows it. */
export function snippetLabel(client: SnippetClient): string {
  const found = SNIPPET_CLIENTS.find((c) => c.client === client);
  if (!found) throw new Error(`unknown MCP client ${String(client)}`);
  return found.label;
}

/** Characters a POSIX shell takes literally in a bare word. */
const BARE_WORD = /^[A-Za-z0-9_./-]+$/;

/**
 * The bridge path as one shell word. The macOS path holds a space and an
 * apostrophe ("Application Support/L'Atelier"), so it is double-quoted, with
 * the four characters a POSIX shell still expands inside double quotes
 * escaped. Windows paths cannot contain `"`, and cmd and PowerShell both take
 * a double-quoted path as one word without escapes.
 */
export function shellQuotePath(path: string, platform: NodeJS.Platform): string {
  if (platform === 'win32') return `"${path}"`;
  if (BARE_WORD.test(path)) return path;
  return `"${path.replace(/[\\"$`]/g, (c) => `\\${c}`)}"`;
}

/**
 * The `claude mcp add` command. The name comes first: `-e` takes several
 * values, so anything after it up to `--` would be read as another variable.
 * `--scope user` makes the server available in every project.
 */
function claudeCodeCommand(bridgePath: string, token: string, platform: NodeJS.Platform, serverName: string): string {
  return `claude mcp add ${serverName} --scope user -e LATELIER_AGENT_TOKEN=${token} -- ${shellQuotePath(bridgePath, platform)}`;
}

/** The command Settings shows as an example. It carries the placeholder, never a token. */
export function claudeCodeCommandTemplate(bridgePath: string, platform: NodeJS.Platform, serverName: string = MCP_SERVER_NAME): string {
  return claudeCodeCommand(bridgePath, TOKEN_PLACEHOLDER, platform, serverName);
}

/**
 * The ready-to-paste MCP client configuration (X27 §5.2): the absolute path of
 * the bridge's per-user copy, no args, and the token in the environment. For
 * Claude Code it is either the `claude mcp add` command or the JSON, which
 * also names the transport.
 */
export function configSnippet(
  client: SnippetClient,
  bridgePath: string,
  token: string,
  platform: NodeJS.Platform,
  serverName: string = MCP_SERVER_NAME,
): string {
  // The bridge refuses any other character, so a token outside the class could never connect: say so now.
  if (!TOKEN_RE.test(token)) throw new Error('refusing to write a configuration for a malformed Agent Token');
  if (client === 'claude-code-cli') return claudeCodeCommand(bridgePath, token, platform, serverName);
  const server = {
    ...(client === 'claude-code' ? { type: 'stdio' } : {}),
    command: bridgePath,
    args: [] as string[],
    env: { LATELIER_AGENT_TOKEN: token },
  };
  return JSON.stringify({ mcpServers: { [serverName]: server } }, null, 2);
}

/** One setup per client with the placeholder where the token goes, for Settings to show. Never holds a token. */
export function snippetTemplates(
  bridgePath: string,
  platform: NodeJS.Platform,
  serverName: string = MCP_SERVER_NAME,
): Record<SnippetClient, string> {
  const out = {} as Record<SnippetClient, string>;
  for (const { client } of SNIPPET_CLIENTS) out[client] = configSnippet(client, bridgePath, TOKEN_PLACEHOLDER, platform, serverName);
  return out;
}
