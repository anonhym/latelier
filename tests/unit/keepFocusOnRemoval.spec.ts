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

  function row(control: string, role = 'row') {
    const s = setup();
    s.list.innerHTML = `<div role="${role}">${control}</div>`;
    return { ...s, row: s.list.firstElementChild as HTMLElement, field: s.list.firstElementChild!.firstElementChild as HTMLElement };
  }

  it.each([
    ['<input>', 'row'],
    ['<input type="text">', 'treeitem'],
    ['<textarea></textarea>', 'row'],
  ])('does not turn what is typed into %s into list keys when its %s leaves (#1158)', async (html, role) => {
    const { row: el, field, focus, enter } = row(html, role);
    enter(field);
    await remove(field, el);
    expect(focus).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(document.body);
  });

  it('takes focus back from an editor that closes while its row stays', async () => {
    const { list, field, enter } = row('<input>');
    enter(field);
    await remove(field);
    expect(document.activeElement).toBe(list);
  });

  it.each(['<input type="checkbox">', '<button>b</button>'])('takes focus back when the row of %s leaves', async (html) => {
    const { list, row: el, field, enter } = row(html);
    enter(field);
    await remove(field, el);
    expect(document.activeElement).toBe(list);
  });

  it('takes focus back from a text field that is in no row', async () => {
    const { list, enter } = setup();
    list.innerHTML = '<input>';
    const field = list.firstElementChild as HTMLElement;
    enter(field);
    await remove(field);
    expect(document.activeElement).toBe(list);
  });
});
