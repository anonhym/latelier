import { describe, it, expect } from 'vitest';
import { withLease } from '../../electron/agent/readOps';
import { AgentToolError } from '../../electron/agent/errorMap';
import type { ToolContext } from '../../electron/agent/tools';
import type { AgentGate, AgentSessionIdentity } from '../../electron/agent/AgentGate';

/** No test here files or reads a Proposal: a call that reaches one is a bug in the test. */
const NO_PROPOSALS = {
  propose: (): never => {
    throw new Error('no Proposals in this test');
  },
  statusFor: (): never => {
    throw new Error('no Proposals in this test');
  },
  listForToken: (): never => {
    throw new Error('no Proposals in this test');
  },
};

/** No test here files or reads a Note Proposal: a call that reaches one is a bug in the test. */
/** `show_query` is not under test here: filing a request is a test failure. */
const NO_QUERY_REQUESTS = {
  plan: () => {
    throw new Error('not under test');
  },
};
const NO_NOTE_PROPOSALS = {
  submit: (): never => {
    throw new Error('no Note Proposals in this test');
  },
  statusFor: () => null,
};

const session: AgentSessionIdentity = { sessionId: 's', tokenId: 't', tokenHash: 'h', tokenName: 'n', clientName: null, clientVersion: null };

function context(state: { revoked: boolean; released: number }, controller = new AbortController()): ToolContext {
  const gate = {
    acquire: async () => ({
      client: {},
      signal: controller.signal,
      assertStill: () => {
        if (state.revoked) throw new AgentToolError('CANCELLED');
      },
      stopReason: (cause?: unknown) => new AgentToolError('ACCESS_OFF', 'stopped by the lease', undefined, { cause }),
      release: () => {
        state.released += 1;
      },
    }),
  };
  return { gate: gate as unknown as AgentGate, session, signal: new AbortController().signal, log: { warn: () => undefined }, refs: { effective: () => [] }, notes: { effective: () => [] }, proposals: NO_PROPOSALS, noteProposals: NO_NOTE_PROPOSALS, queryRequests: NO_QUERY_REQUESTS, openLink: () => undefined };
}

describe('withLease', () => {
  it('returns the result while the lease still holds, and frees the slot', async () => {
    const state = { revoked: false, released: 0 };
    await expect(withLease({ connectionId: 'a' }, context(state), async () => 'ok')).resolves.toBe('ok');
    expect(state.released).toBe(1);
  });

  it('discards a result when the lease was revoked while fn was still awaiting cleanup', async () => {
    const state = { revoked: false, released: 0 };
    const run = withLease({ connectionId: 'a' }, context(state), async () => {
      await Promise.resolve();
      state.revoked = true;
      return 'LEAK';
    });
    await expect(run).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(state.released).toBe(1);
  });

  it('reports a driver failure after an abort by why the lease stopped, keeping the failure as its cause', async () => {
    const state = { revoked: false, released: 0 };
    const controller = new AbortController();
    const driver = new Error('driver says the topology closed');
    const run = withLease({ connectionId: 'a' }, context(state, controller), async () => {
      controller.abort();
      throw driver;
    });
    await expect(run).rejects.toMatchObject({ code: 'ACCESS_OFF', message: 'stopped by the lease', cause: driver });
    expect(state.released).toBe(1);
  });

  it('lets a failure through untouched when nothing aborted', async () => {
    const state = { revoked: false, released: 0 };
    const driver = new Error('a real fault');
    await expect(withLease({ connectionId: 'a' }, context(state), async () => Promise.reject(driver))).rejects.toBe(driver);
  });

  it('lets an app error through untouched even after an abort', async () => {
    const state = { revoked: false, released: 0 };
    const controller = new AbortController();
    const refusal = new AgentToolError('NAMESPACE_DENIED');
    const run = withLease({ connectionId: 'a' }, context(state, controller), async () => {
      controller.abort();
      throw refusal;
    });
    await expect(run).rejects.toBe(refusal);
  });
});
