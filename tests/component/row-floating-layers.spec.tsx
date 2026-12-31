import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { ActionIcon } from '@mantine/core';
import { act, fireEvent, render, screen, waitFor } from '../helpers/render';
import { FullValuePopover } from '../../src/pages/Workspace/views/FullValuePopover';
import { RowTooltip } from '../../src/components/RowTooltip';

afterEach(() => {
  vi.useRealTimers();
});

/** Every render React makes of `node` as it mounts: anything past the first was scheduled by mounting it. */
function phasesOnMount(node: React.ReactNode): string[] {
  const phases: string[] = [];
  render(
    <React.Profiler id="row" onRender={(_id, phase) => phases.push(phase)}>
      {node}
    </React.Profiler>,
  );
  return phases;
}

function TooltipButton() {
  return (
    <RowTooltip label="Edit document">
      <ActionIcon aria-label="Edit document 1">e</ActionIcon>
    </RowTooltip>
  );
}

function FullValue({ initial = false }: { initial?: boolean }) {
  const [opened, setOpened] = React.useState(initial);
  return <FullValuePopover display="hello" copyText="hello" isString opened={opened} onChange={setOpened} visible />;
}

// A steady scroll mounts rows on every frame. State set while a row mounts
// links each frame's commits into one chain, and at 50 React throws "Maximum
// update depth exceeded" (#1049).
describe('mounting a row schedules no update', () => {
  it('RowTooltip', () => {
    expect(phasesOnMount(<TooltipButton />)).toEqual(['mount']);
  });

  it('a closed FullValuePopover', () => {
    expect(phasesOnMount(<FullValue />)).toEqual(['mount']);
  });
});

describe('RowTooltip', () => {
  const button = () => screen.getByRole('button', { name: 'Edit document 1' });

  it('opens after resting on the button, describes it, and closes on leave', () => {
    vi.useFakeTimers();
    render(<TooltipButton />);
    const before = button();

    fireEvent.mouseEnter(before);
    act(() => { vi.advanceTimersByTime(399); });
    expect(screen.queryByRole('tooltip')).toBeNull();
    act(() => { vi.advanceTimersByTime(1); });

    expect(screen.getByRole('tooltip').textContent).toBe('Edit document');
    // The same element: a swapped button would drop focus and lose the click in progress.
    expect(button()).toBe(before);
    const describedBy = before.getAttribute('aria-describedby');
    expect(document.getElementById(describedBy!)?.textContent).toBe('Edit document');

    fireEvent.mouseLeave(before);
    expect(screen.queryByRole('tooltip')).toBeNull();
    expect(before.hasAttribute('aria-describedby')).toBe(false);
  });

  it('never opens for a pointer that only passes over', () => {
    vi.useFakeTimers();
    render(<TooltipButton />);
    fireEvent.mouseEnter(button());
    act(() => { vi.advanceTimersByTime(200); });
    fireEvent.mouseLeave(button());
    act(() => { vi.advanceTimersByTime(1000); });
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('leaves no timer behind when its row unmounts', () => {
    vi.useFakeTimers();
    const timersLeftBy = (interact: () => void) => {
      const { unmount } = render(<TooltipButton />);
      interact();
      unmount();
      const left = vi.getTimerCount();
      vi.clearAllTimers();
      return left;
    };
    // React and the provider leave timers of their own, so compare with a row nobody hovered.
    const untouched = timersLeftBy(() => {});
    expect(timersLeftBy(() => fireEvent.mouseEnter(button()))).toBe(untouched);
  });

  it('opens at once on keyboard focus; Escape and blur close it', () => {
    render(<TooltipButton />);
    act(() => button().focus());
    expect(screen.getByRole('tooltip')).toBeTruthy();
    fireEvent.keyDown(button(), { key: 'Escape' });
    expect(screen.queryByRole('tooltip')).toBeNull();

    act(() => button().blur());
    act(() => button().focus());
    expect(screen.getByRole('tooltip')).toBeTruthy();
    act(() => button().blur());
    expect(screen.queryByRole('tooltip')).toBeNull();
  });
});

describe('FullValuePopover', () => {
  it('keeps the same trigger when it opens, and names the dialog it controls', () => {
    render(<FullValue />);
    const trigger = screen.getByRole('button', { name: 'Expand cell value' });
    expect(trigger.getAttribute('aria-haspopup')).toBe('dialog');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(trigger);

    const dialog = screen.getByRole('dialog', { name: 'Full value' });
    expect(screen.getByRole('button', { name: 'Expand cell value' })).toBe(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(trigger.getAttribute('aria-controls')).toBe(dialog.id);
  });

  it('opens when it mounts already opened, as a row scrolled back into view does', async () => {
    render(<FullValue initial />);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('dialog', { name: 'Full value' })));
  });
});
