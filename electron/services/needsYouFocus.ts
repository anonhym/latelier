/** What the click on a notification needs of the window. */
export interface FocusableWindow {
  isDestroyed(): boolean;
  isMinimized(): boolean;
  isLoading(): boolean;
  restore(): void;
  show(): void;
  focus(): void;
  /** Pushes `agentAccess:focus-needs-you-event` to the renderer. */
  sendFocusRequest(): void;
}

export interface NeedsYouFocusDeps {
  window: () => FocusableWindow | null;
  /** Opens a window; on macOS the app outlives its last window, so a click can arrive with none. */
  createWindow: () => void;
}

/**
 * The click on an OS notification: bring the window forward and have the
 * renderer show Agents Home. With no window (macOS keeps the app running
 * after the last one closes), or one still loading, there is no renderer
 * listening yet, so the request is held and delivered when the window's page
 * has loaded.
 */
export class NeedsYouFocus {
  private deps: NeedsYouFocusDeps;
  private pending = false;

  constructor(deps: NeedsYouFocusDeps) {
    this.deps = deps;
  }

  request(): void {
    const w = this.deps.window();
    if (w === null || w.isDestroyed()) {
      this.pending = true;
      this.deps.createWindow();
      return;
    }
    if (w.isLoading()) {
      this.pending = true;
      return;
    }
    this.deliver(w);
  }

  /** The window's page finished loading: deliver a request that was held. */
  onPageLoaded(): void {
    if (!this.pending) return;
    const w = this.deps.window();
    if (w === null || w.isDestroyed()) return;
    this.pending = false;
    this.deliver(w);
  }

  private deliver(w: FocusableWindow): void {
    this.pending = false;
    if (w.isMinimized()) w.restore();
    w.show();
    w.focus();
    w.sendFocusRequest();
  }
}
