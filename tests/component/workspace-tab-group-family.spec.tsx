import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, waitFor, within } from '../helpers/render';
import { MemoryRouter } from 'react-router-dom';
import Workspace from '../../src/pages/Workspace';
import { installAtelierMock, multiConnectionMock, uninstallAtelierMock } from '../helpers/atelierMock';

afterEach(() => uninstallAtelierMock());

describe('Tab tooltip — the Family name', () => {
  it('names a member\'s Family in its tab tooltip, and nothing for a Connection with none', async () => {
    installAtelierMock({
      ...multiConnectionMock({
        connections: [
          { id: 'c1', name: 'Prod', familyId: 'f1', familyName: 'Acme' },
          { id: 'c2', name: 'Staging', color: '#8A4B00', familyId: null, familyName: null },
        ],
        tabs: [
          { id: 'a', connectionId: 'c1', collection: 'alpha', isActive: true },
          { id: 'x', connectionId: 'c2', collection: 'xray' },
        ],
      }),
    });
    render(
      <MemoryRouter initialEntries={['/workspace']}>
        <Workspace />
      </MemoryRouter>,
    );

    const strip = within(await screen.findByRole('tablist', { name: 'Open tabs' }));
    await waitFor(() => expect(strip.getAllByRole('group')).toHaveLength(2));
    const alpha = strip.getByRole('tab', { name: 'alpha — Prod' });
    expect(alpha.title).toMatch(/^Prod \(Acme\) · /);
    expect(strip.getByRole('tab', { name: 'xray — Staging' }).title).toMatch(/^Staging · /);
    // The strip carries no header and so no visible Family text.
    expect(strip.queryByText('Acme')).toBeNull();
  });
});
