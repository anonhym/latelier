import { render, waitFor } from '@testing-library/react';
import { ScriptEditor } from '../../src/components/LazyScriptEditor';

/**
 * The app loads the editor on first use, so the first one a test file renders
 * is a placeholder. Run this in `beforeAll` and every test after it gets the
 * editor at once, whichever test runs first.
 */
export async function loadScriptEditor(): Promise<void> {
  const view = render(<ScriptEditor value="" onChange={() => {}} />);
  await waitFor(() => {
    if (view.container.querySelector('[aria-busy]')) throw new Error('the script editor has not loaded');
  }, { timeout: 15_000 });
  view.unmount();
}
