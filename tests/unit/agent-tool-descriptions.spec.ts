import { describe, it, expect } from 'vitest';
import { AGENT_TOOLS, SERVER_INSTRUCTIONS, toolListEntries } from '../../electron/agent/tools';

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

  it('lists distinct, server_info and collection_stats as read-only tools that never reach beyond the database', () => {
    for (const name of ['distinct', 'server_info', 'collection_stats']) {
      const entry = entries.find((e) => e.name === name);
      expect(entry, name).toBeDefined();
      expect(entry!.annotations, name).toEqual({ readOnlyHint: true, openWorldHint: false });
    }
  });

  it('shapes the three new tools\u2019 fields as the spec lists them', () => {
    const fields = (name: string) => Object.keys((entries.find((e) => e.name === name)!.inputSchema as Schema).properties ?? {});
    expect(fields('distinct')).toEqual(['connectionId', 'database', 'collection', 'field', 'filter', 'limit']);
    expect(fields('server_info')).toEqual(['connectionId']);
    expect(fields('collection_stats')).toEqual(['connectionId', 'database', 'collection']);
  });

  it('names the three new tools, and the distinct cap, in the server instructions', () => {
    for (const name of ['server_info', 'collection_stats', 'distinct']) expect(SERVER_INSTRUCTIONS, name).toContain(name);
    expect(SERVER_INSTRUCTIONS).toContain('distinct returns 100 values by default, at most 1000.');
  });

  it('keeps $collStats in the instructions\u2019 list of what an Agent may not write', () => {
    expect(SERVER_INSTRUCTIONS).toContain('($out, $merge, $collStats, $indexStats, $currentOp, $search and others outside the read allowlist)');
  });

  it('names every topology server_info can answer, unknown included', () => {
    const description = entries.find((e) => e.name === 'server_info')!.description;
    for (const kind of ['standalone', 'replicaSet', 'sharded', 'unknown']) expect(description, kind).toContain(kind);
  });
});
