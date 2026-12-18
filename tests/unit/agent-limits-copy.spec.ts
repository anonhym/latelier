import { describe, it, expect } from 'vitest';
import { AGENT_OPEN_TIMEOUT_MS, MAX_QUEUE_WAIT_MS, MAX_RUNNING, MAX_WAITING } from '../../electron/agent/agentLimits';
import { SERVER_INSTRUCTIONS } from '../../electron/agent/tools';
import { LIMITS } from '../../src/features/agents/capabilitiesCopy';

/**
 * The renderer cannot import `electron/`, so the Setup limits card repeats the
 * numbers an Agent is held to. This is the one place that ties the copies to
 * the enforced values.
 */
describe('the load limits an Agent and a user are told', () => {
  it('shows the running and waiting counts, and the wait, that the gate enforces', () => {
    const card = LIMITS.find((l) => l.caption.startsWith('running + waiting'));
    expect(card?.value).toBe(`${MAX_RUNNING} + ${MAX_WAITING}`);
    expect(card?.caption).toContain(`(${MAX_QUEUE_WAIT_MS / 1000} s at most)`);
  });

  it('tells an Agent the same numbers in the server instructions', () => {
    expect(SERVER_INSTRUCTIONS).toContain(`at most ${MAX_RUNNING} run at once per Connection and up to ${MAX_WAITING} more wait, each for at most ${MAX_QUEUE_WAIT_MS / 1000} seconds`);
    expect(SERVER_INSTRUCTIONS).toContain(`opening the Connection's Agent client is limited to ${AGENT_OPEN_TIMEOUT_MS / 1000} seconds`);
    expect(SERVER_INSTRUCTIONS).toContain('a call that cannot get a slot fails with BUSY');
  });
});
