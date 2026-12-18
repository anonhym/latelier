import { describe, it, expect } from 'vitest';
import { RESTORE_ATTEMPT_LIMIT, ScrollRestore, type Scroller } from '../../src/features/agents/scrollRestore';

/** A scroller that stops at the end of its content, as a real one does. */
function scroller(limit: { max: number }): Scroller {
  let top = 0;
  return {
    get scrollTop() {
      return top;
    },
    set scrollTop(v: number) {
      top = Math.max(0, Math.min(v, limit.max));
    },
  };
}

describe('ScrollRestore', () => {
  it('is not restoring when nothing was saved', () => {
    const r = new ScrollRestore(0);
    expect(r.restoring).toBe(false);
    const s = scroller({ max: 100 });
    r.attempt(s);
    expect(s.scrollTop).toBe(0);
  });

  it('tries again as content grows, and stops once the offset is reached', () => {
    const limit = { max: 100 };
    const s = scroller(limit);
    const r = new ScrollRestore(300);
    r.attempt(s);
    expect(s.scrollTop).toBe(100);
    expect(r.restoring).toBe(true);
    expect(r.position).toBe(300);
    limit.max = 400;
    r.attempt(s);
    expect(s.scrollTop).toBe(300);
    expect(r.restoring).toBe(false);
    limit.max = 10;
    r.attempt(s);
    expect(r.position).toBe(300);
  });

  it('stops where it is when the content finished or failed to load', () => {
    for (const state of [{ settled: true }, { failed: true }]) {
      const s = scroller({ max: 100 });
      const r = new ScrollRestore(300);
      r.attempt(s, state);
      expect(r.restoring).toBe(false);
      expect(r.position).toBe(100);
      const grown = scroller({ max: 1000 });
      r.attempt(grown);
      expect(grown.scrollTop).toBe(0);
    }
  });

  it('gives up after the attempt limit', () => {
    const s = scroller({ max: 100 });
    const r = new ScrollRestore(300);
    for (let i = 1; i < RESTORE_ATTEMPT_LIMIT; i++) {
      r.attempt(s);
      expect(r.restoring).toBe(true);
    }
    r.attempt(s);
    expect(r.restoring).toBe(false);
    expect(r.position).toBe(100);
  });

  it('ends at the first scroll the user makes, and records where they went', () => {
    const limit = { max: 100 };
    const s = scroller(limit);
    const r = new ScrollRestore(300);
    r.attempt(s);
    r.onScroll(s);
    expect(r.restoring).toBe(true);
    s.scrollTop = 40;
    r.onScroll(s);
    expect(r.restoring).toBe(false);
    expect(r.position).toBe(40);
    limit.max = 1000;
    r.attempt(s);
    expect(s.scrollTop).toBe(40);
    s.scrollTop = 70;
    r.onScroll(s);
    expect(r.position).toBe(70);
  });

  it('reads a scroll before any attempt as the user\'s', () => {
    const s = scroller({ max: 100 });
    const r = new ScrollRestore(300);
    s.scrollTop = 1;
    r.onScroll(s);
    expect(r.restoring).toBe(false);
    expect(r.position).toBe(1);
  });

  it('forgets the offset when its list changes', () => {
    const r = new ScrollRestore(300);
    r.reset();
    expect(r.restoring).toBe(false);
    expect(r.position).toBe(0);
  });
});
