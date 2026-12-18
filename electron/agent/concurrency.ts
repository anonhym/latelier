import { MAX_QUEUE_WAIT_MS, MAX_RUNNING, MAX_WAITING } from './agentLimits.ts';
import { AgentToolError, BUSY_WAITED_MESSAGE } from './errorMap.ts';

export { MAX_QUEUE_WAIT_MS, MAX_RUNNING, MAX_WAITING };

interface Waiter {
  grant: () => void;
}

/**
 * The per-Connection cap on Agent operations (X27 §6.4). A call takes a slot,
 * or waits in the queue for one for at most `maxWaitMs`, or is refused with
 * BUSY: at once when the queue is full, with its own wording when the wait ran
 * out. A waiter whose signal aborts leaves the queue with CANCELLED, so a
 * revoked call never holds a place.
 */
export class Semaphore {
  private running = 0;
  private queue: Waiter[] = [];
  private maxRunning: number;
  private maxWaiting: number;
  private maxWaitMs: number;

  constructor(maxRunning = MAX_RUNNING, maxWaiting = MAX_WAITING, maxWaitMs = MAX_QUEUE_WAIT_MS) {
    this.maxRunning = maxRunning;
    this.maxWaiting = maxWaiting;
    this.maxWaitMs = maxWaitMs;
  }

  /** Resolves with an idempotent `release`. */
  acquire(signal: AbortSignal): Promise<() => void> {
    if (signal.aborted) return Promise.reject(new AgentToolError('CANCELLED'));
    if (this.running < this.maxRunning) {
      this.running += 1;
      return Promise.resolve(this.releaser());
    }
    if (this.queue.length >= this.maxWaiting) return Promise.reject(new AgentToolError('BUSY'));
    return new Promise<() => void>((resolve, reject) => {
      const leave = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        this.queue = this.queue.filter((w) => w !== waiter);
      };
      const onAbort = () => {
        leave();
        reject(new AgentToolError('CANCELLED'));
      };
      const waiter: Waiter = {
        grant: () => {
          clearTimeout(timer);
          signal.removeEventListener('abort', onAbort);
          resolve(this.releaser());
        },
      };
      // A call that never gets a slot answers in time to be retried, instead of holding its place for ever.
      const timer = setTimeout(() => {
        leave();
        reject(new AgentToolError('BUSY', BUSY_WAITED_MESSAGE));
      }, this.maxWaitMs);
      signal.addEventListener('abort', onAbort, { once: true });
      this.queue.push(waiter);
    });
  }

  /** How many calls wait for a slot right now. */
  get waiting(): number {
    return this.queue.length;
  }

  /** True when nothing runs and nothing waits, so the owner can forget this semaphore. */
  get idle(): boolean {
    return this.running === 0 && this.queue.length === 0;
  }

  private releaser(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.queue.shift();
      if (next) {
        // The slot passes straight to the next waiter: `running` stays as it is.
        next.grant();
      } else {
        this.running -= 1;
      }
    };
  }
}
