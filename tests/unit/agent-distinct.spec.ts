import { describe, it, expect, vi } from 'vitest';
import { ReadConcern, ReadPreference } from 'mongodb';
import { runDistinct } from '../../electron/agent/readOps';
import type { AgentGate } from '../../electron/agent/AgentGate';
import type { ToolContext } from '../../electron/agent/tools';

const INPUT = { connectionId: 'c', database: 'geo', collection: 'places', field: 'n', limit: 10 };

/** A lease whose client records what a distinct hands the driver. */
function setup(inherited: { readPreference?: ReadPreference; readConcern?: ReadConcern } = {}) {
  const { signal } = new AbortController();
  const command = vi.fn().mockResolvedValue({ values: [1, 2], ok: 1 });
  const db = vi.fn((dbName: string) => ({
    command,
    collection: (collectionName: string) => ({ dbName, collectionName, ...inherited }),
  }));
  const lease = { client: { db }, signal, assertStill: () => undefined, release: () => undefined };
  const gate = { acquire: async () => lease } as unknown as AgentGate;
  return { ctx: { gate } as unknown as ToolContext, signal, command };
}

describe('runDistinct', () => {
  it('hands the distinct command the lease signal, the time limit, the comment and what the Connection reads with', async () => {
    const readPreference = ReadPreference.secondaryPreferred;
    const readConcern = new ReadConcern('majority');
    const s = setup({ readPreference, readConcern });
    await expect(runDistinct(INPUT, s.ctx)).resolves.toMatchObject({ count: 2 });
    expect(s.command.mock.calls).toEqual([
      [
        { distinct: 'places', key: 'n', query: {}, maxTimeMS: 10_000, comment: 'latelier-agent', readConcern },
        { signal: s.signal, readPreference },
      ],
    ]);
    expect(s.command.mock.calls[0]?.[1].signal).toBe(s.signal);
  });

  it('sends no read concern when the Connection sets none', async () => {
    const s = setup();
    await runDistinct(INPUT, s.ctx);
    expect(s.command.mock.calls[0]?.[0]).not.toHaveProperty('readConcern');
  });
});
