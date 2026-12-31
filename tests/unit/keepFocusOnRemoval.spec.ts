// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type React from 'react';
import { keepFocusOnRemoval } from '../../src/hooks/keepFocusOnRemoval';

function setup() {
  document.body.innerHTML = '<div id="list" tabindex="0"><button id="in">in</button></div><button id="out">out</button>';
  const list = document.getElementById('list')!;
  const control = document.getElementById('in')!;
  const outside = document.getElementById('out')!;
  const focus = vi.spyOn(list, 'focus');
  const enter = (target: HTMLElement) => {
    target.focus();
    keepFocusOnRemoval({ currentTarget: list, target } as unknown as React.FocusEvent);
  };
  return { list, control, outside, focus, enter };
}

/** What Chromium does on removal, which jsdom does not: `blur` while still attached, then gone. */
async function remove(el: HTMLElement, from: HTMLElement = el) {
  el.blur();
  from.remove();
  await Promise.resolve();
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('keepFocusOnRemoval', () => {
  it('focuses the list, without scrolling, when the focused control is removed', async () => {
    const { list, control, focus, enter } = setup();
    enter(control);
    await remove(control);
    expect(document.activeElement).toBe(list);
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  });

  it('leaves a control that merely loses focus', async () => {
    const { control, focus, enter } = setup();
    enter(control);
    control.blur();
    await Promise.resolve();
    expect(focus).not.toHaveBeenCalled();
  });

  it('leaves focus where something else put it', async () => {
    const { control, outside, focus, enter } = setup();
    enter(control);
    control.blur();
    outside.focus();
    control.remove();
    await Promise.resolve();
    expect(document.activeElement).toBe(outside);
    expect(focus).not.toHaveBeenCalled();
  });

  it('does nothing when the list is removed with the control', async () => {
    const { list, control, focus, enter } = setup();
    enter(control);
    await remove(control, list);
    expect(focus).not.toHaveBeenCalled();
  });

  it('ignores an element outside the list, as a portal is', async () => {
    const { outside, focus, enter } = setup();
    enter(outside);
    await remove(outside);
    expect(focus).not.toHaveBeenCalled();
  });

  it('ignores the list itself', () => {
    const { list, enter } = setup();
    const listen = vi.spyOn(list, 'addEventListener');
    enter(list);
    expect(listen).not.toHaveBeenCalled();
  });

  it('listens once per focus', async () => {
    const { list, control, outside, focus, enter } = setup();
    enter(control);
    outside.focus();
    // The first blur's microtask runs while the control is still there.
    await Promise.resolve();
    list.appendChild(control);
    focus.mockClear();
    // Focused again without an `onFocus` of the list: the first listener is spent.
    control.focus();
    await remove(control);
    expect(focus).not.toHaveBeenCalled();
  });
});
