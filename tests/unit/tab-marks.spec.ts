import { describe, expect, it } from 'vitest';
import { tabAgentSeeded, tabUnsaved } from '../../src/pages/Workspace/tabMarks';
import type { WorkspaceTab } from '@shared/types';

const coll = (state: object) => ({ kind: 'collection', state }) as unknown as WorkspaceTab;
const script = { kind: 'script', state: { title: 'Script 1', aggregation: { dirty: true }, agentSeeded: true } } as unknown as WorkspaceTab;

describe('tabUnsaved', () => {
  it('is true only for unsaved pipeline edits', () => {
    expect(tabUnsaved(coll({ aggregation: { dirty: true } }))).toBe(true);
    expect(tabUnsaved(coll({ aggregation: { dirty: false } }))).toBe(false);
    expect(tabUnsaved(coll({ aggregation: {} }))).toBe(false);
    expect(tabUnsaved(coll({}))).toBe(false);
    expect(tabUnsaved(script)).toBe(false);
  });

  it('is true for a script that differs from its Saved Script', () => {
    const linked = (source: string) =>
      ({ kind: 'script', state: { title: 'A', source, savedId: 's', stored: { name: 'A', source: '1' } } }) as unknown as WorkspaceTab;
    expect(tabUnsaved(linked('1'))).toBe(false);
    expect(tabUnsaved(linked('2'))).toBe(true);
  });
});

describe('tabAgentSeeded', () => {
  it('is true while an Agent\u2019s query is unrun, and not once the flag is cleared', () => {
    expect(tabAgentSeeded(coll({ agentSeeded: true }))).toBe(true);
    expect(tabAgentSeeded(coll({ agentSeeded: false }))).toBe(false);
    expect(tabAgentSeeded(coll({ agentSeeded: undefined }))).toBe(false);
    // A seeded pipeline carries its own mark.
    expect(tabAgentSeeded(coll({ aggregation: { agentSeeded: true } }))).toBe(true);
    expect(tabAgentSeeded(coll({ aggregation: { agentSeeded: false } }))).toBe(false);
    expect(tabAgentSeeded(coll({ aggregation: {} }))).toBe(false);
    expect(tabAgentSeeded(script)).toBe(false);
  });
});
