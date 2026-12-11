import { describe, it, expect } from 'vitest';
import { AGENT_TOOLS, toolListEntries } from '../../electron/agent/tools';

type Schema = { type?: unknown; description?: unknown; properties?: Record<string, Schema>; items?: Schema };

const entries = toolListEntries(AGENT_TOOLS);

describe('what an Agent reads in tools/list', () => {
  it('lists every tool with a description of its own', () => {
    expect(entries.length).toBeGreaterThan(10);
    for (const entry of entries) expect(entry.description.trim().length, entry.name).toBeGreaterThan(10);
  });

  it.each(entries.map((entry) => [entry.name, entry] as const))('%s describes every one of its fields', (_name, entry) => {
    const properties = (entry.inputSchema as Schema).properties ?? {};
    for (const [field, schema] of Object.entries(properties)) {
      expect(typeof schema.description, `${entry.name}.${field}`).toBe('string');
      expect((schema.description as string).trim().length, `${entry.name}.${field}`).toBeGreaterThan(10);
    }
  });

  it('describes the stages of a pipeline as well as the pipeline', () => {
    for (const tool of ['aggregate', 'explain_aggregate']) {
      const pipeline = (entries.find((e) => e.name === tool)!.inputSchema as Schema).properties!.pipeline!;
      expect(pipeline.description).toMatch(/stages/);
      expect(typeof pipeline.items?.description).toBe('string');
    }
  });

  it('still lists a filter, projection, sort and pipeline stage as objects', () => {
    const find = (entries.find((e) => e.name === 'find')!.inputSchema as Schema).properties!;
    for (const field of ['filter', 'projection', 'sort']) expect(find[field]!.type, field).toBe('object');
    const aggregate = (entries.find((e) => e.name === 'aggregate')!.inputSchema as Schema).properties!;
    expect(aggregate.pipeline!.items!.type).toBe('object');
  });

  it('says the same thing about a Connection id in every tool that takes one', () => {
    const texts = new Set(
      entries
        .map((entry) => (entry.inputSchema as Schema).properties?.connectionId?.description)
        .filter((text): text is string => typeof text === 'string'),
    );
    expect(texts.size).toBe(1);
    expect([...texts][0]).toContain('list_connections');
  });
});
