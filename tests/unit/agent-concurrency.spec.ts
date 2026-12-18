import { getEventListeners } from 'node:events';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { AGENT_OPEN_TIMEOUT_MS } from '../../electron/agent/agentLimits';
import { MAX_QUEUE_WAIT_MS, MAX_RUNNING, MAX_WAITING, Semaphore } from '../../electron/agent/concurrency';
import { BUSY_WAITED_MESSAGE, defaultAgentMessage } from '../../electron/agent/errorMap';

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

/** A promise's state without awaiting it, so a test can say "still waiting". */
function track<T>(promise: Promise<T>) {
  const state = { settled: false, value: undefined as T | undefined, error: undefined as unknown };
  promise.then(
    (value) => {
      state.settled = true;
      state.value = value;
    },
    (error: unknown) => {
      state.settled = true;
      state.error = error;
    },
  );
  return state;
}

const live = () => new AbortController().signal;

describe('Semaphore', () => {
  it('takes the limits from X27 §6.4: two running, sixteen waiting, each for 15 s, and a 5 s open', () => {
    expect(MAX_RUNNING).toBe(2);
    expect(MAX_WAITING).toBe(16);
    expect(MAX_QUEUE_WAIT_MS).toBe(15_000);
    expect(AGENT_OPEN_TIMEOUT_MS).toBe(5_000);
  });

  it('admits two at once and makes the third wait', async () => {
    const s = new Semaphore();
    await s.acquire(live());
    await s.acquire(live());
    const third = track(s.acquire(live()));
    await flush();
    expect(third.settled).toBe(false);
  });

  it('hands a freed slot to the oldest waiter, first come first served', async () => {
    const s = new Semaphore();
    const release = await s.acquire(live());
    await s.acquire(live());
    const order: number[] = [];
    const a = s.acquire(live()).then(() => order.push(1));
    const b = s.acquire(live()).then(() => order.push(2));
    release();
    await a;
    expect(order).toEqual([1]);
    expect(track(b).settled).toBe(false);
  });

  it('refuses the nineteenth concurrent call with BUSY and keeps the eighteen in place', async () => {
    const s = new Semaphore();
    const held = [await s.acquire(live()), await s.acquire(live())];
    const waiting = Array.from({ length: 16 }, () => track(s.acquire(live())));
    await expect(s.acquire(live())).rejects.toMatchObject({ code: 'BUSY' });
    await flush();
    expect(waiting.every((w) => !w.settled)).toBe(true);
    held[0]!();
    await flush();
    expect(waiting.filter((w) => w.settled)).toHaveLength(1);
  });

  it('keeps the number of running operations at two while slots pass to waiters', async () => {
    const s = new Semaphore();
    const first = await s.acquire(live());
    await s.acquire(live());
    const queued = track(s.acquire(live()));
    first();
    await flush();
    expect(queued.settled).toBe(true);
    // Two still run (the second and the waiter): a new call must wait.
    const next = track(s.acquire(live()));
    await flush();
    expect(next.settled).toBe(false);
  });

  it('frees the slot when the last waiter is served and nothing is queued', async () => {
    const s = new Semaphore();
    const a = await s.acquire(live());
    const b = await s.acquire(live());
    a();
    b();
    const c = track(s.acquire(live()));
    const d = track(s.acquire(live()));
    await flush();
    expect(c.settled && d.settled).toBe(true);
  });

  it('lets a waiter that aborts leave the queue with CANCELLED, so its place is free again', async () => {
    const s = new Semaphore(1, 1);
    await s.acquire(live());
    const ctrl = new AbortController();
    const waiter = s.acquire(ctrl.signal);
    await expect(s.acquire(live())).rejects.toMatchObject({ code: 'BUSY' });
    ctrl.abort();
    await expect(waiter).rejects.toMatchObject({ code: 'CANCELLED' });
    const again = track(s.acquire(live()));
    await flush();
    expect(again.settled).toBe(false);
    expect(again.error).toBeUndefined();
  });

  it('does not run a waiter that was aborted when a slot frees up', async () => {
    const s = new Semaphore(1, 2);
    const release = await s.acquire(live());
    const ctrl = new AbortController();
    const aborted = s.acquire(ctrl.signal);
    const kept = track(s.acquire(live()));
    ctrl.abort();
    await expect(aborted).rejects.toMatchObject({ code: 'CANCELLED' });
    release();
    await flush();
    expect(kept.settled).toBe(true);
    expect(kept.error).toBeUndefined();
  });

  it('refuses an already-aborted signal with CANCELLED even when a slot is free', async () => {
    const s = new Semaphore();
    const ctrl = new AbortController();
    ctrl.abort();
    await expect(s.acquire(ctrl.signal)).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(s.idle).toBe(true);
  });

  it('stops listening to a waiter signal once it has been served', async () => {
    const s = new Semaphore(1, 1);
    const release = await s.acquire(live());
    const ctrl = new AbortController();
    const waiter = s.acquire(ctrl.signal);
    release();
    await waiter;
    // Aborting after the grant must not throw or free a slot twice.
    ctrl.abort();
    const next = track(s.acquire(live()));
    await flush();
    expect(next.settled).toBe(false);
  });

  it('makes release idempotent', async () => {
    const s = new Semaphore(1, 1);
    const release = await s.acquire(live());
    release();
    release();
    await s.acquire(live());
    const second = track(s.acquire(live()));
    await flush();
    expect(second.settled).toBe(false);
  });

  it('is idle only when nothing runs and nothing waits', async () => {
    const s = new Semaphore(1, 1);
    expect(s.idle).toBe(true);
    const release = await s.acquire(live());
    expect(s.idle).toBe(false);
    const waiter = s.acquire(live());
    release();
    expect(s.idle).toBe(false);
    (await waiter)();
    expect(s.idle).toBe(true);
  });

  it('is idle again after a waiter aborts while another call runs only when that call ends', async () => {
    const s = new Semaphore(1, 1);
    const release = await s.acquire(live());
    const ctrl = new AbortController();
    const waiter = s.acquire(ctrl.signal);
    ctrl.abort();
    await expect(waiter).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(s.idle).toBe(false);
    release();
    expect(s.idle).toBe(true);
  });

  it('holds no listener on a waiter signal once it is served, or once it has aborted', async () => {
    const s = new Semaphore(1, 2);
    const release = await s.acquire(live());
    const served = new AbortController();
    const aborted = new AbortController();
    const first = s.acquire(served.signal);
    const second = s.acquire(aborted.signal);
    expect(getEventListeners(served.signal, 'abort')).toHaveLength(1);
    expect(getEventListeners(aborted.signal, 'abort')).toHaveLength(1);
    release();
    await first;
    expect(getEventListeners(served.signal, 'abort')).toHaveLength(0);
    aborted.abort();
    await expect(second).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(getEventListeners(aborted.signal, 'abort')).toHaveLength(0);
  });

  it('counts the calls that wait, and not those that run or left', async () => {
    const s = new Semaphore(1, 3);
    expect(s.waiting).toBe(0);
    const release = await s.acquire(live());
    expect(s.waiting).toBe(0);
    const ctrl = new AbortController();
    track(s.acquire(live()));
    const left = s.acquire(ctrl.signal);
    expect(s.waiting).toBe(2);
    ctrl.abort();
    await expect(left).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(s.waiting).toBe(1);
    release();
    expect(s.waiting).toBe(0);
  });

  it('is not idle while a waiter is queued, even when nothing runs', () => {
    const s = new Semaphore(0, 1);
    const waiter = s.acquire(live());
    expect(s.idle).toBe(false);
    track(waiter);
  });

  describe('the bounded wait', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    const rejection = (p: Promise<unknown>) => p.then(() => null, (e: { code?: string; message?: string }) => e);

    it('answers all ten calls of a parallel batch, two at a time, none refused', async () => {
      vi.useFakeTimers();
      const s = new Semaphore();
      const done: number[] = [];
      let running = 0;
      let peak = 0;
      const batch = Array.from({ length: 10 }, (_, i) =>
        s.acquire(live()).then(async (release) => {
          running += 1;
          peak = Math.max(peak, running);
          await new Promise((r) => setTimeout(r, 1000));
          running -= 1;
          done.push(i);
          release();
        }),
      );
      await vi.advanceTimersByTimeAsync(5000);
      await Promise.all(batch);
      expect(done).toHaveLength(10);
      expect(peak).toBe(2);
    });

    it('fails a call BUSY with the waited wording once it has waited the whole bound, and not a moment before', async () => {
      vi.useFakeTimers();
      const s = new Semaphore(1, 1);
      await s.acquire(live());
      const waiter = track(s.acquire(live()));
      await vi.advanceTimersByTimeAsync(MAX_QUEUE_WAIT_MS - 1);
      expect(waiter.settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(waiter.settled).toBe(true);
      expect(waiter.error).toMatchObject({ code: 'BUSY', message: BUSY_WAITED_MESSAGE });
    });

    it('says something different from the queue-full BUSY, and both name the numbers', async () => {
      vi.useFakeTimers();
      expect(BUSY_WAITED_MESSAGE).toBe(
        'This call waited 15 s for a free slot on this Connection and was not run. Try again in a few seconds, or send fewer calls at once.',
      );
      const s = new Semaphore(1, 0);
      await s.acquire(live());
      const full = await rejection(s.acquire(live()));
      expect(full?.message).toBe(defaultAgentMessage('BUSY'));
      expect(full?.message).not.toBe(BUSY_WAITED_MESSAGE);
    });

    it('takes the wait from the third constructor argument', async () => {
      vi.useFakeTimers();
      const s = new Semaphore(1, 1, 250);
      await s.acquire(live());
      const waiter = track(s.acquire(live()));
      await vi.advanceTimersByTimeAsync(249);
      expect(waiter.settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(waiter.error).toMatchObject({ code: 'BUSY' });
    });

    it('times each waiter from its own start', async () => {
      vi.useFakeTimers();
      const s = new Semaphore(1, 2, 1000);
      await s.acquire(live());
      const first = track(s.acquire(live()));
      await vi.advanceTimersByTimeAsync(600);
      const second = track(s.acquire(live()));
      await vi.advanceTimersByTimeAsync(400);
      expect(first.error).toMatchObject({ code: 'BUSY' });
      expect(second.settled).toBe(false);
      await vi.advanceTimersByTimeAsync(600);
      expect(second.error).toMatchObject({ code: 'BUSY' });
    });

    it('takes a timed-out waiter out of the queue, so a freed slot goes to the next one and the count stays right', async () => {
      vi.useFakeTimers();
      const s = new Semaphore(1, 2, 1000);
      const release = await s.acquire(live());
      const expired = track(s.acquire(live()));
      await vi.advanceTimersByTimeAsync(600);
      const kept = track(s.acquire(live()));
      await vi.advanceTimersByTimeAsync(400);
      expect(expired.error).toMatchObject({ code: 'BUSY' });
      // Its place is free again: a new waiter queues instead of being refused.
      const third = track(s.acquire(live()));
      expect(third.error).toBeUndefined();
      release();
      await vi.advanceTimersByTimeAsync(0);
      expect(kept.settled).toBe(true);
      expect(kept.error).toBeUndefined();
      expect(third.settled).toBe(false);
    });

    it('is idle again once its only waiter has timed out and the holder has finished', async () => {
      vi.useFakeTimers();
      const s = new Semaphore(1, 1, 1000);
      const release = await s.acquire(live());
      track(s.acquire(live()));
      await vi.advanceTimersByTimeAsync(1000);
      expect(s.idle).toBe(false);
      release();
      expect(s.idle).toBe(true);
    });

    it('clears the timer when a slot is granted, so a served call is never failed later', async () => {
      vi.useFakeTimers();
      const s = new Semaphore(1, 1, 1000);
      const release = await s.acquire(live());
      const waiter = track(s.acquire(live()));
      expect(vi.getTimerCount()).toBe(1);
      release();
      await vi.advanceTimersByTimeAsync(0);
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(5000);
      expect(waiter.settled).toBe(true);
      expect(waiter.error).toBeUndefined();
    });

    it('clears the timer when a waiter aborts, and answers CANCELLED rather than BUSY', async () => {
      vi.useFakeTimers();
      const s = new Semaphore(1, 1, 1000);
      await s.acquire(live());
      const ctrl = new AbortController();
      const waiter = track(s.acquire(ctrl.signal));
      ctrl.abort();
      await vi.advanceTimersByTimeAsync(0);
      expect(vi.getTimerCount()).toBe(0);
      expect(waiter.error).toMatchObject({ code: 'CANCELLED' });
    });

    it('stops listening to the waiter signal once the wait has run out', async () => {
      vi.useFakeTimers();
      const s = new Semaphore(1, 1, 1000);
      await s.acquire(live());
      const ctrl = new AbortController();
      track(s.acquire(ctrl.signal));
      expect(getEventListeners(ctrl.signal, 'abort')).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1000);
      expect(getEventListeners(ctrl.signal, 'abort')).toHaveLength(0);
    });

    it('starts no timer for a call that gets a slot at once or is refused for a full queue', async () => {
      vi.useFakeTimers();
      const s = new Semaphore(1, 0, 1000);
      await s.acquire(live());
      await rejection(s.acquire(live()));
      expect(vi.getTimerCount()).toBe(0);
    });
  });
});
