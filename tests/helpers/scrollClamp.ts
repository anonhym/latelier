// jsdom has no layout: an element's scrollTop is a free number. A real scroller stops at the end of its
// content, so a restore made before the content arrived lands short. This gives elements that clamp, to a
// limit the test sets (by `data-testid`), and a ResizeObserver whose callbacks the test fires.
import { vi } from 'vitest';

const stored = new WeakMap<Element, number>();
const limits = new Map<string, number | (() => number)>();
const observers: Array<{ target: Element; fire: () => void }> = [];

const limitOf = (el: Element): number => {
  const limit = limits.get(el.getAttribute('data-testid') ?? '');
  if (limit === undefined) return Number.POSITIVE_INFINITY;
  return typeof limit === 'function' ? limit() : limit;
};

/** Installs the clamping `scrollTop` and the controllable ResizeObserver; the returned function removes them. */
export function installScrollClamp() {
  const original = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop');
  const originalObserver = globalThis.ResizeObserver;
  Object.defineProperty(Element.prototype, 'scrollTop', {
    configurable: true,
    get(this: Element) {
      return stored.get(this) ?? 0;
    },
    set(this: Element, value: number) {
      stored.set(this, Math.max(0, Math.min(value, limitOf(this))));
    },
  });
  class ControlledResizeObserver {
    private readonly callback: ResizeObserverCallback;
    private mine: Element[] = [];
    constructor(callback: ResizeObserverCallback) {
      this.callback = callback;
    }
    observe(target: Element) {
      this.mine.push(target);
      observers.push({ target, fire: () => this.callback([], this as unknown as ResizeObserver) });
    }
    unobserve() {}
    disconnect() {
      for (const t of this.mine) {
        const at = observers.findIndex((o) => o.target === t);
        if (at >= 0) observers.splice(at, 1);
      }
      this.mine = [];
    }
  }
  vi.stubGlobal('ResizeObserver', ControlledResizeObserver);
  return () => {
    if (original) Object.defineProperty(Element.prototype, 'scrollTop', original);
    vi.stubGlobal('ResizeObserver', originalObserver);
    limits.clear();
    observers.length = 0;
  };
}

/** Where the content of the element with this test id ends: the farthest it can scroll. */
export function setScrollLimit(testId: string, limit: number | (() => number)) {
  limits.set(testId, limit);
}

/** The element's content changed height: fires the resize observers watching `target`. */
export function contentResized(target: Element | null) {
  for (const o of observers.filter((x) => x.target === target)) o.fire();
}
