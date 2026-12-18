import { describe, it, expect } from 'vitest';
import { afterPasteLines, DOCTOR_CHECKS_TOKEN, pasteWhere } from '../../src/features/agents/connectCopy';

describe('pasteWhere', () => {
  it('tells the command client to run it, and names the entry to merge for the JSON clients', () => {
    expect(pasteWhere('claude-code-cli', 'latelier-x')).toBe("Paste the command into a terminal and run it. It adds L'Atelier to Claude Code in every project.");
    expect(pasteWhere('claude-code', 'latelier-x')).toBe("Paste it into Claude Code's MCP configuration, or merge its latelier-x entry into the servers you already have.");
    expect(pasteWhere('claude-desktop', 'latelier-x')).toBe("Paste it into Claude Desktop's MCP settings, or merge its latelier-x entry into the servers you already have.");
    expect(pasteWhere('cursor', 'latelier-x')).toBe("Paste it into Cursor's MCP settings, or merge its latelier-x entry into the servers you already have.");
  });
});

describe('afterPasteLines', () => {
  it('gives check, remove and troubleshoot lines for the command client only', () => {
    expect(afterPasteLines('claude-code-cli', 'latelier-x', '/b/bridge', false)).toEqual([
      'Check it: claude mcp list should show latelier-x connected.',
      'Remove it: claude mcp remove latelier-x --scope user.',
      'Troubleshoot: run "/b/bridge" --doctor; it checks that the bridge can reach the app.',
    ]);
    for (const c of ['claude-code', 'claude-desktop', 'cursor'] as const) expect(afterPasteLines(c, 'latelier', '/b', false)).toEqual([]);
  });

  it('promises the token check only once --doctor does it', () => {
    expect(afterPasteLines('claude-code-cli', 'latelier', '/b/bridge', true)[2]).toBe(
      'Troubleshoot: run "/b/bridge" --doctor with LATELIER_AGENT_TOKEN set; it checks the bridge, the app and the token.',
    );
    expect(typeof DOCTOR_CHECKS_TOKEN).toBe('boolean');
  });
});
