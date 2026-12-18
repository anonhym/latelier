import type { Logger } from '../log.ts';
import { needsYouEntries, notificationsFor, type NeedsYouNotice, type NoteProposalFacts, type ProposalFacts, type QueryFacts, type RequestFacts } from '../agent/needsYou.ts';

export interface NeedsYouNotifierDeps {
  /** `app.setBadgeCount`. */
  setBadgeCount: (count: number) => void;
  /** Shows one OS notification; `onClick` runs when the user clicks it. */
  notify: (notice: Pick<NeedsYouNotice, 'title' | 'body'>, onClick: () => void) => void;
  /** Whether the app's window has focus. */
  isFocused: () => boolean;
  /** The `agents.notifyOutsideWindow` preference. */
  notifyEnabled: () => boolean;
  /** The Connection requests open now. */
  requests: () => readonly RequestFacts[];
  /** The Proposals open now (pending or later). */
  proposals: () => readonly ProposalFacts[];
  /** The Note Proposals open now (pending or later). */
  noteProposals: () => readonly NoteProposalFacts[];
  /** The Query requests open now (X30 §20); none when not given. */
  queries?: () => readonly QueryFacts[];
  /** The user clicked a notification: focus the window and show Agents Home. */
  onClick: () => void;
  log: Pick<Logger, 'warn'>;
  platform: NodeJS.Platform;
}

/**
 * Tells the user, outside the window, what Needs you holds (X30 §8, §19.8): a
 * badge on the app icon with the count, and an OS notification per new item
 * when the preference is on and the window is in the background. The first
 * look only learns what is already there, so nothing present at launch
 * notifies. `setBadgeCount` is a no-op on Windows, so it is not called there.
 */
export class NeedsYouNotifier {
  private deps: NeedsYouNotifierDeps;
  private seen: Set<string> | null = null;
  private badge = 0;
  private looking = false;
  private lookAgain = false;

  constructor(deps: NeedsYouNotifierDeps) {
    this.deps = deps;
  }

  /**
   * Looks again at what needs the user: call after every change to the requests or the Proposals.
   * Reading the Proposals can expire one, which announces itself and calls this again: that look
   * is run after the current one instead of inside it.
   */
  refresh(): void {
    if (this.looking) {
      this.lookAgain = true;
      return;
    }
    this.looking = true;
    try {
      do {
        this.lookAgain = false;
        this.look();
      } while (this.lookAgain);
    } catch (err) {
      // Called from the Proposal sweep and a state push: a failure here must not break either.
      this.deps.log.warn('agent', 'could not update the badge or notification for Needs you', { errName: err instanceof Error ? err.name : typeof err });
    } finally {
      this.looking = false;
    }
  }

  private look(): void {
    const entries = needsYouEntries(this.deps.requests(), this.deps.proposals(), this.deps.noteProposals(), this.deps.queries?.() ?? []);
    if (entries.length !== this.badge) {
      this.badge = entries.length;
      if (this.deps.platform !== 'win32') this.deps.setBadgeCount(entries.length);
    }
    // The first look is launch: what is already open is not news.
    const notices = this.seen === null ? [] : notificationsFor(this.seen, entries, this.deps.isFocused(), this.deps.notifyEnabled());
    this.seen = new Set(entries.map((e) => e.key));
    for (const notice of notices) this.deps.notify({ title: notice.title, body: notice.body }, this.deps.onClick);
  }
}

/**
 * Every open item, page after page: the notifier counts what it is given, so a cut list would drop items
 * from the badge. Only an empty page ends the read, never a short one.
 */
export function readAllOpen<T extends { id: string; createdAt: string }>(
  page: (q: { limit: number; before?: { createdAt: string; id: string } }) => T[],
): T[] {
  const out: T[] = [];
  let before: { createdAt: string; id: string } | undefined;
  for (;;) {
    const items = page({ limit: 200, ...(before ? { before } : {}) });
    if (items.length === 0) return out;
    const last = items[items.length - 1]!;
    out.push(...items);
    before = { createdAt: last.createdAt, id: last.id };
  }
}
