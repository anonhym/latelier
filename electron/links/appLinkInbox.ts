import type { ReceivedAppLink } from '@shared/types';
import { parseAppLink } from './appLink.ts';

/** What delivering a link needs of the window. */
export interface LinkWindow {
  isDestroyed(): boolean;
  isMinimized(): boolean;
  restore(): void;
  show(): void;
  focus(): void;
  /** Pushes `app:open-link-event`: a ping, so the renderer takes the link. */
  sendLinkPing(): void;
}

export interface AppLinkInboxDeps {
  window: () => LinkWindow | null;
  /** Opens a window; on macOS the app outlives its last one, so a link can arrive with none. */
  createWindow: () => void;
  /** False until the app is ready and its database open: a link that launched the app waits for that. */
  ready: () => boolean;
  /** Whether a link brings the window to the screen; false for a test instance, whose windows stay hidden. Default true. */
  showWindow?: boolean;
  /** Told the kind of each link received, never its text. */
  onReceived?: (kind: ReceivedAppLink['kind']) => void;
}

/**
 * The one link main holds for the renderer (X32 §4). A link is parsed as it
 * arrives and kept until the renderer takes it; a newer link replaces an
 * older one that was never taken. The window comes forward; the renderer is
 * pinged, and also asks by itself when its Workspace mounts, so a link that
 * arrived before anything listened is still taken, and taken once.
 */
export class AppLinkInbox {
  private readonly deps: AppLinkInboxDeps;
  private pending: ReceivedAppLink | null = null;

  constructor(deps: AppLinkInboxDeps) {
    this.deps = deps;
  }

  receive(raw: unknown): void {
    const link = parseAppLink(raw);
    this.pending = link;
    this.deps.onReceived?.(link.kind);
    if (!this.deps.ready()) return;
    const w = this.deps.window();
    if (w === null || w.isDestroyed()) {
      // The new window's page asks for the link once it mounts.
      this.deps.createWindow();
      return;
    }
    if (w.isMinimized()) w.restore();
    if (this.deps.showWindow !== false) w.show();
    w.focus();
    w.sendLinkPing();
  }

  /** The held link, cleared, so each link lands once. */
  take(): ReceivedAppLink | null {
    const link = this.pending;
    this.pending = null;
    return link;
  }
}
