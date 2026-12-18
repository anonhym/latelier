import { describe, expect, it } from 'vitest';
import { isTabNavKey, movedTab, scrollCorrection, tabStopId } from '../../src/pages/Workspace/tabStripKeys';

const key = (k: string, mods: Partial<Record<'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey', boolean>> = {}) => ({
  key: k,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...mods,
});

describe('isTabNavKey', () => {
  it.each(['ArrowLeft', 'ArrowRight', 'Home', 'End'])('takes a bare %s', (k) => {
    expect(isTabNavKey(key(k))).toBe(true);
  });

  it.each(['ArrowUp', 'ArrowDown', 'Enter', 'a', 'Tab'])('leaves %s alone', (k) => {
    expect(isTabNavKey(key(k))).toBe(false);
  });

  it.each(['metaKey', 'ctrlKey', 'altKey', 'shiftKey'] as const)('leaves a %s arrow to its owner (⌘⌥←/→ cycles the Focused Tab)', (mod) => {
    expect(isTabNavKey(key('ArrowRight', { [mod]: true }))).toBe(false);
    expect(isTabNavKey(key('Home', { [mod]: true }))).toBe(false);
  });
});

describe('movedTab', () => {
  const order = ['a', 'b', 'c'];

  it('steps right and left', () => {
    expect(movedTab(order, 'a', 'ArrowRight')).toBe('b');
    expect(movedTab(order, 'c', 'ArrowLeft')).toBe('b');
  });

  it('wraps at both ends', () => {
    expect(movedTab(order, 'c', 'ArrowRight')).toBe('a');
    expect(movedTab(order, 'a', 'ArrowLeft')).toBe('c');
  });

  it('jumps to the ends', () => {
    expect(movedTab(order, 'b', 'Home')).toBe('a');
    expect(movedTab(order, 'b', 'End')).toBe('c');
  });

  it('stays on a lone tab', () => {
    expect(movedTab(['a'], 'a', 'ArrowRight')).toBe('a');
    expect(movedTab(['a'], 'a', 'ArrowLeft')).toBe('a');
  });

  it('moves nowhere from a tab that is not drawn', () => {
    expect(movedTab(order, 'zz', 'ArrowRight')).toBeNull();
    expect(movedTab([], 'a', 'Home')).toBeNull();
  });
});

describe('tabStopId', () => {
  const order = ['a', 'b', 'c'];

  it('is the Focused Tab by default', () => {
    expect(tabStopId(order, 'b', null)).toBe('b');
  });

  it('follows where focus rested while the same tab is Focused', () => {
    expect(tabStopId(order, 'b', { id: 'c', forFocused: 'b' })).toBe('c');
  });

  it('returns to the Focused Tab once it changes', () => {
    expect(tabStopId(order, 'a', { id: 'c', forFocused: 'b' })).toBe('a');
  });

  it('ignores a rest on a tab that is gone', () => {
    expect(tabStopId(order, 'b', { id: 'zz', forFocused: 'b' })).toBe('b');
  });

  it('falls back to the first tab, so the strip stays reachable with nothing focused', () => {
    expect(tabStopId(order, null, null)).toBe('a');
    expect(tabStopId(order, 'zz', null)).toBe('a');
  });

  it('is null with no tab', () => {
    expect(tabStopId([], null, null)).toBeNull();
  });
});

describe('scrollCorrection', () => {
  const view = { left: 0, right: 500 };

  it('is zero for a tab clear of both pinned edges', () => {
    expect(scrollCorrection({ left: 150, right: 250 }, view, 100, 80)).toBe(0);
    expect(scrollCorrection({ left: 100, right: 420 }, view, 100, 80)).toBe(0);
  });

  it('scrolls left by what a pinned header covers of the tab', () => {
    expect(scrollCorrection({ left: 60, right: 160 }, view, 100, 80)).toBe(-40);
  });

  it('scrolls right by what the pinned right edge covers', () => {
    expect(scrollCorrection({ left: 300, right: 450 }, view, 100, 80)).toBe(30);
  });

  it('follows the measured inset: a longer header moves the margin', () => {
    expect(scrollCorrection({ left: 150, right: 250 }, view, 100, 80)).toBe(0);
    expect(scrollCorrection({ left: 150, right: 250 }, view, 220, 80)).toBe(-70);
  });

  it('keeps the left edge of a tab wider than the gap', () => {
    // 100..420 of gap against a 500-wide tab: right edge is 300 over, left needs 0.
    expect(scrollCorrection({ left: 100, right: 600 }, view, 100, 80)).toBe(0);
    expect(scrollCorrection({ left: 150, right: 700 }, view, 100, 80)).toBe(50);
  });

  it('honours a view that is not at the origin', () => {
    expect(scrollCorrection({ left: 1040, right: 1100 }, { left: 1000, right: 1500 }, 100, 80)).toBe(-60);
  });
});
