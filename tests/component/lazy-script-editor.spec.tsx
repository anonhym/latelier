import { render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ScriptEditor } from '../../src/components/LazyScriptEditor';

describe('the script editor, loaded on first use', () => {
  it('holds the editor’s box until it arrives, then shows the current text', async () => {
    const { container, rerender } = render(<ScriptEditor value="first" onChange={() => {}} height={280} testId="ed" />);
    const placeholder = container.firstElementChild as HTMLElement;
    expect(placeholder.getAttribute('aria-busy')).toBe('true');
    expect(placeholder.style.height).toBe('280px');
    expect(placeholder.style.width).toBe('100%');
    // Not the editor, so nothing looking for the editor may find it.
    expect(screen.queryByTestId('ed')).toBeNull();

    // A value that changes while loading is the one the editor opens with.
    rerender(<ScriptEditor value="second" onChange={() => {}} height={280} testId="ed" />);

    await waitFor(() => expect(screen.getByTestId('ed').querySelector('.cm-content')?.textContent).toBe('second'));
    expect(screen.getByTestId('ed').style.height).toBe('280px');
    expect(container.querySelector('[aria-busy]')).toBeNull();
  });
});
