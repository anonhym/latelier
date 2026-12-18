import type { SnippetClient } from '@shared/types';

/**
 * Whether the bridge's `--doctor` checks the Agent Token. It does: it sends the
 * handshake and reports whether the app accepts the token, so the paste text
 * tells the user to run it with the token set.
 */
export const DOCTOR_CHECKS_TOKEN = true;

/**
 * Where each client's setup goes (X30 §6), by the server name the setup
 * registers. Claude Desktop and Cursor name their MCP settings without a menu
 * path until those paths are checked against the current clients by hand.
 */
export function pasteWhere(client: SnippetClient, serverName: string): string {
  switch (client) {
    case 'claude-code-cli':
      return "Paste the command into a terminal and run it. It adds L'Atelier to Claude Code in every project.";
    case 'claude-code':
      return `Paste it into Claude Code's MCP configuration, or merge its ${serverName} entry into the servers you already have.`;
    case 'claude-desktop':
      return `Paste it into Claude Desktop's MCP settings, or merge its ${serverName} entry into the servers you already have.`;
    case 'cursor':
      return `Paste it into Cursor's MCP settings, or merge its ${serverName} entry into the servers you already have.`;
  }
}

/**
 * What to run afterwards, for the one client with a command line to check
 * with: how to see the server, how to remove it, and the bridge's own check.
 */
export function afterPasteLines(
  client: SnippetClient,
  serverName: string,
  bridgePath: string,
  doctorChecksToken: boolean = DOCTOR_CHECKS_TOKEN,
): string[] {
  if (client !== 'claude-code-cli') return [];
  const doctor = doctorChecksToken
    ? `Troubleshoot: run "${bridgePath}" --doctor with LATELIER_AGENT_TOKEN set; it checks the bridge, the app and the token.`
    : `Troubleshoot: run "${bridgePath}" --doctor; it checks that the bridge can reach the app.`;
  return [
    `Check it: claude mcp list should show ${serverName} connected.`,
    `Remove it: claude mcp remove ${serverName} --scope user.`,
    doctor,
  ];
}

/** The placeholder main writes where the token goes. */
export const TOKEN_PLACEHOLDER = 'YOUR_TOKEN';
