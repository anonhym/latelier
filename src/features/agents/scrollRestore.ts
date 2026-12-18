/** How many times a restore tries before it gives up: a page whose content never grows must not scroll for ever. */
export const RESTORE_ATTEMPT_LIMIT = 20;

/** The part of a scroller the restore reads and moves. */
export interface Scroller {
  scrollTop: number;
}

/**
 * Puts a scroller back where it was left. Its content often arrives after it
 * mounts (a list reading its rows, a page reading its sessions), and a scroller
 * shorter than the saved offset stops short, so `attempt` is called again as
 * content arrives. The restore ends when the offset is reached, when the
 * content is known to have finished (`settled`) or failed, after
 * `RESTORE_ATTEMPT_LIMIT` tries, or at the first scroll the user makes.
 */
export class ScrollRestore {
  private armed: boolean;
  private attempts = 0;
  private lastSet = -1;
  private left: number;
  private readonly target: number;

  constructor(target: number) {
    this.target = target;
    this.armed = target > 0;
    this.left = target;
  }

  /** Whether another `attempt` would still move the scroller. */
  get restoring(): boolean {
    return this.armed;
  }

  /** Where to record the scroller on leaving: the offset still being restored to, else where it is. */
  get position(): number {
    return this.armed ? this.target : this.left;
  }

  attempt(scroller: Scroller, state: { settled?: boolean; failed?: boolean } = {}): void {
    if (!this.armed) return;
    this.attempts += 1;
    scroller.scrollTop = this.target;
    this.lastSet = scroller.scrollTop;
    if (this.lastSet >= this.target || state.settled || state.failed || this.attempts >= RESTORE_ATTEMPT_LIMIT) {
      this.armed = false;
      this.left = this.lastSet;
    }
  }

  /** Called on every scroll event: ones the restore caused are ignored; any other is the user's, and ends the restore. */
  onScroll(scroller: Scroller): void {
    if (this.armed && scroller.scrollTop === this.lastSet) return;
    this.armed = false;
    this.left = scroller.scrollTop;
  }

  /** The list changed: the offset belongs to the old one. */
  reset(): void {
    this.armed = false;
    this.left = 0;
  }
}
