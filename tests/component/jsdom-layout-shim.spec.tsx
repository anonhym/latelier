import { createRef } from 'react';
import { describe, it, expect } from 'vitest';
import { act, render, screen } from '../helpers/render';
import { List, type ListImperativeAPI, type RowComponentProps } from 'react-window';

// #114: the guard for `Element.scrollTo` in tests/helpers/jsdomSetup.ts. Without it react-window only moves its
// mounted window on a `scrollToRow`, and forgets the jump the next time it reads `scrollTop`.

function Row({ index, style, label }: RowComponentProps<{ label: string }>) {
  return <div style={style}>{`${label} ${index}`}</div>;
}

describe('jsdom layout shim', () => {
  it('a long scrollToRow jump keeps its target mounted when the rows change afterwards', () => {
    const list = createRef<ListImperativeAPI>();
    const ui = (label: string) => <List listRef={list} rowComponent={Row} rowProps={{ label }} rowCount={200} rowHeight={20} />;
    const { rerender } = render(ui('row'));

    act(() => list.current!.scrollToRow({ index: 199 }));
    rerender(ui('changed'));

    expect(screen.getByText('changed 199')).toBeDefined();
    expect(screen.queryByText('changed 0')).toBeNull();
  });
});
