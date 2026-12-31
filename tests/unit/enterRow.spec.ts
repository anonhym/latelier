// @vitest-environment jsdom
//
// jsdom has no layout, so each test drives the frames and the row's position
// itself. That the row really comes back is the e2e suite's to prove.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enterRow, isPlainTab } from '../../src/hooks/enterRow';

const MAX_FRAMES = 60;
let frames: FrameRequestCallback[];

function flush(times = 1): void {
  for (let i = 0; i < times; i++) {
    const due = frames;
    frames = [];
    for (const cb of due) cb(0);
  }
}

function makeList(activeId = 'row-1'): HTMLElement {
  const list = document.createElement('div');
  list.tabIndex = 0;
  list.setAttribute('aria-activedescendant', activeId);
  document.body.appendChild(list);
  list.focus();
  return list;
}

function mountRow(list: HTMLElement, html: string, top = 10): { row: HTMLElement; moveTo: (top: number) => void } {
  const row = document.createElement('div');
  row.id = 'row-1';
  row.innerHTML = html;
  list.appendChild(row);
  const moveTo = (y: number) => {
    vi.spyOn(row, 'getBoundingClientRect').mockReturnValue({ top: y } as DOMRect);
  };
  moveTo(top);
  return { row, moveTo };
}

beforeEach(() => {
  frames = [];
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
});
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe('enterRow', () => {
  it('scrolls at once, and again each frame until the row mounts and holds still, then focuses its first control', () => {
    const list = makeList();
    const scroll = vi.fn();
    enterRow(list, 'row-1', scroll);
    expect(scroll).toHaveBeenCalledTimes(1);
    flush(2);
    expect(scroll).toHaveBeenCalledTimes(3);

    const { row } = mountRow(list, '<button>a</button><button>b</button>');
    flush();
    expect(document.activeElement).toBe(list);
    expect(scroll).toHaveBeenCalledTimes(4);
    flush();
    expect(document.activeElement).toBe(row.querySelector('button'));
    expect(scroll).toHaveBeenCalledTimes(4);
    expect(frames).toHaveLength(0);
  });

  it('does not focus while the row is still being pushed around', () => {
    const list = makeList();
    const { row, moveTo } = mountRow(list, '<button>a</button>', 10);
    enterRow(list, 'row-1', vi.fn());
    flush();
    moveTo(400);
    flush();
    expect(document.activeElement).toBe(list);
    flush();
    expect(document.activeElement).toBe(row.querySelector('button'));
  });

  it.each([
    ['taken out of the Tab order', '<button tabindex="-1">x</button>'],
    ['disabled', '<button disabled>x</button>'],
    ['not a link', '<a>x</a>'],
  ])('skips a control that is %s', (_name, first) => {
    const list = makeList();
    const { row } = mountRow(list, `${first}<div tabindex="0" class="want">y</div><button>z</button>`);
    enterRow(list, 'row-1', vi.fn());
    flush(2);
    expect(document.activeElement).toBe(row.querySelector('.want'));
  });

  it.each(['<button>x</button>', '<a href="#x">x</a>', '<input>', '<select></select>', '<textarea></textarea>'])('enters %s', (html) => {
    const list = makeList();
    const { row } = mountRow(list, html);
    enterRow(list, 'row-1', vi.fn());
    flush(2);
    expect(document.activeElement).toBe(row.firstElementChild);
  });

  it('leaves focus on the list when the row has no control', () => {
    const list = makeList();
    mountRow(list, 'text');
    enterRow(list, 'row-1', vi.fn());
    flush(2);
    expect(document.activeElement).toBe(list);
    expect(frames).toHaveLength(0);
  });

  it('gives up, without scrolling, once focus has left the list', () => {
    const list = makeList();
    const elsewhere = document.body.appendChild(document.createElement('input'));
    const { row } = mountRow(list, '<button>a</button>');
    const scroll = vi.fn();
    enterRow(list, 'row-1', scroll);
    elsewhere.focus();
    flush(3);
    expect(document.activeElement).toBe(elsewhere);
    expect(row.contains(document.activeElement)).toBe(false);
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(frames).toHaveLength(0);
  });

  it('gives up, without scrolling, once the list names another row', () => {
    const list = makeList();
    mountRow(list, '<button>a</button>');
    const scroll = vi.fn();
    enterRow(list, 'row-1', scroll);
    list.setAttribute('aria-activedescendant', 'row-2');
    flush(3);
    expect(document.activeElement).toBe(list);
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(frames).toHaveLength(0);
  });

  it('stops asking after the frame cap for a row that never mounts', () => {
    const list = makeList();
    const scroll = vi.fn();
    enterRow(list, 'row-1', scroll);
    flush(MAX_FRAMES + 5);
    expect(scroll).toHaveBeenCalledTimes(1 + MAX_FRAMES);
    expect(frames).toHaveLength(0);
  });
});

describe('isPlainTab', () => {
  const tab = { key: 'Tab', shiftKey: false, ctrlKey: false, metaKey: false, altKey: false };
  it('is Tab with no modifier', () => {
    expect(isPlainTab(tab)).toBe(true);
  });
  it.each([{ key: 'a' }, { shiftKey: true }, { ctrlKey: true }, { metaKey: true }, { altKey: true }])('is not %j', (over) => {
    expect(isPlainTab({ ...tab, ...over })).toBe(false);
  });
});
