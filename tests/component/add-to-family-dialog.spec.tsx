import { describe, it, expect, afterEach, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { render, screen, waitFor } from '../helpers/render';
import { installAtelierMock, uninstallAtelierMock } from '../helpers/atelierMock';
import { AddToFamilyDialog } from '../../src/features/connections/FamilyDialogs';
import type { ConnectionSummary } from '@shared/types';

afterEach(() => uninstallAtelierMock());

const CONN = { id: 'c1', name: 'Client A' } as ConnectionSummary;

describe('AddToFamilyDialog — a new family', () => {
  it('removes the family it just made when adding the connections fails, so a retry meets no orphan', async () => {
    const user = userEvent.setup();
    const create = vi.fn(async () => ({ id: 'new', name: 'Prod', memberIds: [], createdAt: 'x', updatedAt: 'x' }));
    const setMembership = vi.fn(async () => {
      throw new Error('a selected connection no longer exists');
    });
    const del = vi.fn(async () => undefined);
    installAtelierMock({ families: { create, setMembership, delete: del } as never });
    render(<AddToFamilyDialog connections={[CONN]} families={[]} onCancel={() => {}} onDone={() => {}} />);

    await user.type(await screen.findByLabelText('New family name'), 'Prod');
    await user.click(screen.getByRole('button', { name: 'Create family' }));

    await waitFor(() => expect(del).toHaveBeenCalledWith({ id: 'new', keepAsLocal: false }));
    expect(await screen.findByText(/no longer exists/)).toBeTruthy();
  });
});

describe('AddToFamilyDialog — moving a connection', () => {
  const OLD = { id: 'f1', name: 'Old', memberIds: ['c1'], createdAt: 'x', updatedAt: 'x' };
  const NEXT = { id: 'f2', name: 'Next', memberIds: [], createdAt: 'x', updatedAt: 'x' };
  const warning = () => screen.queryByText(/will stop applying to this connection/);

  it('says the old family’s settings stop applying only when they are not kept', async () => {
    const user = userEvent.setup();
    installAtelierMock({});
    render(<AddToFamilyDialog connections={[{ ...CONN, familyId: 'f1' }]} families={[NEXT, OLD]} onCancel={() => {}} onDone={() => {}} />);
    const keep = await screen.findByRole('checkbox', { name: /Keep the old family's settings/ });
    expect(warning()).toBeNull();
    await user.click(keep);
    expect(warning()).toBeTruthy();
    await user.selectOptions(screen.getByLabelText('Family'), 'Old');
    expect(warning()).toBeNull();
  });
});
