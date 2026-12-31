// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type React from 'react';
import { listScrollerProps } from '../../src/hooks/listScrollerProps';

function setup() {
  document.body.innerHTML = '<div id="list" tabindex="0"><div id="scroller"><button id="row">row</button></div></div>';
  const list = document.getElementById('list')!;
  const scroller = document.getElementById('scroller')!;
  const row = document.getElementById('row')!;
  const focus = vi.spyOn(list, 'focus');
  const receive = (target: HTMLElement) =>
    listScrollerProps.onFocus({ target, currentTarget: scroller } as unknown as React.FocusEvent<HTMLElement>);
  return { list, scroller, row, focus, receive };
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('listScrollerProps', () => {
  it('takes the scroller out of the Tab order', () => {
    expect(listScrollerProps.tabIndex).toBe(-1);
  });

  it('hands focus to the list, without scrolling', () => {
    const { list, scroller, focus, receive } = setup();
    receive(scroller);
    expect(document.activeElement).toBe(list);
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  });

  it('leaves focus on a row control', () => {
    const { row, focus, receive } = setup();
    receive(row);
    expect(focus).not.toHaveBeenCalled();
  });

  it('does nothing for a scroller with no parent', () => {
    const scroller = document.createElement('div');
    expect(() =>
      listScrollerProps.onFocus({ target: scroller, currentTarget: scroller } as unknown as React.FocusEvent<HTMLElement>),
    ).not.toThrow();
  });
});
