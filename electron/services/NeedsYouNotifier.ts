import type { AgentConnectionRequest, AgentProposal } from '@shared/types';
import { needsYouEntries, notificationsFor, type NeedsYouNotice } from '../agent/needsYou.ts';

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
  requests: () => readonly AgentConnectionRequest[];
  /** The Proposals open now (pending or later). */
  proposals: () => readonly AgentProposal[];
  /** The user clicked a notification: focus the window and show Agents Home. */
  onClick: () => void;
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
    } finally {
      this.looking = false;
    }
  }

  private look(): void {
    const entries = needsYouEntries(this.deps.requests(), this.deps.proposals());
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
