import { describe, it, expect, vi } from 'vitest';
import { ReadConcern, ReadPreference } from 'mongodb';
import { runCount } from '../../electron/agent/readOps';
import type { AgentGate } from '../../electron/agent/AgentGate';
import type { ToolContext } from '../../electron/agent/tools';

const NEAR = { loc: { $near: { $geometry: { type: 'Point', coordinates: [0, 0] } } } };
const INPUT = { connectionId: 'c', database: 'geo', collection: 'places' };

/** A lease whose client records what a count hands the driver. */
function setup(inherited: { readPreference?: ReadPreference; readConcern?: ReadConcern } = {}) {
  const { signal } = new AbortController();
  const command = vi.fn().mockResolvedValue({ n: 2, ok: 1 });
  const countDocuments = vi.fn().mockResolvedValue(3);
  const db = vi.fn((dbName: string) => ({
    command,
    collection: (collectionName: string) => ({ dbName, collectionName, countDocuments, ...inherited }),
  }));
  const lease = { client: { db }, signal, assertStill: () => undefined, release: () => undefined };
  const gate = { acquire: async () => lease } as unknown as AgentGate;
  return { ctx: { gate } as unknown as ToolContext, signal, command, countDocuments, db };
}

describe('runCount with a filter only a find-style match takes', () => {
  it('hands the count command the lease signal, the time limit, the comment and what the Connection reads with', async () => {
    const readPreference = ReadPreference.secondaryPreferred;
    const readConcern = new ReadConcern('majority');
    const s = setup({ readPreference, readConcern });
    await expect(runCount({ ...INPUT, filter: NEAR }, s.ctx)).resolves.toMatchObject({ count: 2, estimate: false });
    expect(s.command.mock.calls).toEqual([
      [{ count: 'places', query: NEAR, maxTimeMS: 10_000, comment: 'latelier-agent', readConcern }, { signal: s.signal, readPreference }],
    ]);
    expect(s.command.mock.calls[0]?.[1].signal).toBe(s.signal);
    expect(s.db.mock.calls).toEqual([['geo'], ['geo']]);
    expect(s.countDocuments).not.toHaveBeenCalled();
  });

  it('sends no read concern when the Connection sets none', async () => {
    const s = setup();
    await runCount({ ...INPUT, filter: NEAR }, s.ctx);
    expect(s.command.mock.calls[0]?.[0]).not.toHaveProperty('readConcern');
  });

  it('keeps countDocuments for every other filter', async () => {
    const s = setup();
    await expect(runCount({ ...INPUT, filter: { n: 1 } }, s.ctx)).resolves.toMatchObject({ count: 3 });
    expect(s.countDocuments).toHaveBeenCalledWith({ n: 1 }, { maxTimeMS: 10_000, comment: 'latelier-agent', allowDiskUse: false, signal: s.signal });
    expect(s.command).not.toHaveBeenCalled();
  });
});
