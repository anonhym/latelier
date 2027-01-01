// The type-applicability advisory (W04 §2c), through the real drawer: it names
// the mismatch and never stops the row from printing.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { screen, waitFor, fireEvent } from '../helpers/render';
import { mountBuilder, lastQuery } from '../helpers/builderMount';
import { uninstallAtelierMock } from '../helpers/atelierMock';

afterEach(() => {
  uninstallAtelierMock();
  vi.restoreAllMocks();
});

async function typeOperator(op: string) {
  const box = await waitFor(() => screen.getByPlaceholderText('$op'));
  fireEvent.focus(box);
  fireEvent.change(box, { target: { value: op } });
  fireEvent.blur(box);
}

const advisory = () => screen.queryByText(/doesn't apply to/);

describe('operator applicability advisory', () => {
  it('names an operator that does not apply to the value type, and still prints the row', async () => {
    const update = await mountBuilder('{"name":"3"}');
    await waitFor(() => screen.getByPlaceholderText('$op'));
    expect(advisory()).toBeNull();

    await typeOperator('$size');

    expect(advisory()?.textContent).toBe("$size doesn't apply to string");
    expect(screen.getByPlaceholderText('$op').getAttribute('aria-invalid')).not.toBe('true');
    await waitFor(() => expect(lastQuery(update)).toContain('$size'));
  });

  it('stays quiet for an operator that reads its type off the operand', async () => {
    await mountBuilder('{"tags":{"$size":2}}');
    await waitFor(() => screen.getByPlaceholderText('$op'));
    expect(advisory()).toBeNull();
  });
});
