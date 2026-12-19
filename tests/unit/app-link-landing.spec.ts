import { describe, it, expect, vi } from 'vitest';
import type { ConnectionSummary, ReceivedAppLink } from '@shared/types';
import { closedCollectionMessage, landAppLink, NOWHERE_MESSAGE, type AppLinkLanding } from '../../src/features/appLinks/landAppLink';

const OPEN = '11111111-1111-4111-8111-111111111111';
const CLOSED = '22222222-2222-4222-8222-222222222222';
const OTHER = '33333333-3333-4333-8333-333333333333';

function conn(id: string, status: ConnectionSummary['status']): ConnectionSummary {
  return { id, name: id, color: '#000000', host: 'h', port: 27017, connectionType: 'standard', readOnly: false, status };
}

function landing(over: Partial<AppLinkLanding> = {}) {
  const to = {
    connections: [conn(OPEN, 'connected'), conn(CLOSED, 'disconnected')],
    revealConnection: vi.fn(),
    openCollection: vi.fn(),
    showAgentsPage: vi.fn(),
    findSession: vi.fn(async () => ({ tokenId: 't1', tokenName: 'Claude' })),
    proposalIsOpen: vi.fn(async () => true),
    info: vi.fn(),
    error: vi.fn(),
    ...over,
  };
  return to;
}

/** Nothing was done but what the test names. */
function onlyCalled(to: ReturnType<typeof landing>, ...names: Array<keyof ReturnType<typeof landing>>) {
  for (const key of ['revealConnection', 'openCollection', 'showAgentsPage', 'info', 'error'] as const) {
    if (!names.includes(key)) expect(to[key], key).not.toHaveBeenCalled();
  }
}

describe('landAppLink', () => {
  it('reveals a Connection, open or closed, and nothing else', async () => {
    for (const id of [OPEN, CLOSED]) {
      const to = landing();
      await landAppLink({ kind: 'connection', connectionId: id }, to);
      expect(to.revealConnection).toHaveBeenCalledWith(id);
      onlyCalled(to, 'revealConnection');
    }
  });

  it('opens a collection on an open Connection', async () => {
    const to = landing();
    await landAppLink({ kind: 'collection', connectionId: OPEN, database: 'shop', collection: 'orders' }, to);
    expect(to.openCollection).toHaveBeenCalledWith({ connectionId: OPEN, database: 'shop', collection: 'orders' });
    onlyCalled(to, 'openCollection');
  });

  it.each(['disconnected', 'connecting', 'error'] as const)('reveals a %s Connection for a collection link and says to open it', async (status) => {
    const to = landing({ connections: [conn(CLOSED, status)] });
    await landAppLink({ kind: 'collection', connectionId: CLOSED, database: 'shop', collection: 'orders' }, to);
    expect(to.revealConnection).toHaveBeenCalledWith(CLOSED);
    expect(to.info).toHaveBeenCalledWith('Open the Connection to see shop.orders.');
    onlyCalled(to, 'revealConnection', 'info');
  });

  it.each([
    ['admin', 'users'],
    ['LOCAL', 'oplog.rs'],
    ['Config', 'settings'],
    ['shop', 'system.profile'],
    ['shop', 'system.views'],
  ])('says a collection link to %s.%s points nowhere, on an open or a closed Connection', async (database, collection) => {
    for (const connectionId of [OPEN, CLOSED]) {
      const to = landing();
      await landAppLink({ kind: 'collection', connectionId, database, collection }, to);
      expect(to.error).toHaveBeenCalledWith(NOWHERE_MESSAGE);
      onlyCalled(to, 'error');
    }
  });

  it('opens a collection whose name only resembles a refused one', async () => {
    const to = landing();
    await landAppLink({ kind: 'collection', connectionId: OPEN, database: 'administrator', collection: 'mysystem.x' }, to);
    expect(to.openCollection).toHaveBeenCalled();
  });

  it('says a Connection or collection link to no saved Connection points nowhere', async () => {
    for (const link of [
      { kind: 'connection', connectionId: OTHER },
      { kind: 'collection', connectionId: OTHER, database: 'd', collection: 'c' },
    ] as ReceivedAppLink[]) {
      const to = landing();
      await landAppLink(link, to);
      expect(to.error).toHaveBeenCalledWith(NOWHERE_MESSAGE);
      onlyCalled(to, 'error');
    }
  });

  it('opens an open Proposal on Home, and says a closed or unknown one points nowhere', async () => {
    const to = landing();
    await landAppLink({ kind: 'proposal', proposalId: OTHER }, to);
    expect(to.proposalIsOpen).toHaveBeenCalledWith(OTHER);
    expect(to.showAgentsPage).toHaveBeenCalledWith({ kind: 'home', proposalId: OTHER });
    onlyCalled(to, 'showAgentsPage');

    const gone = landing({ proposalIsOpen: vi.fn(async () => false) });
    await landAppLink({ kind: 'proposal', proposalId: OTHER }, gone);
    expect(gone.error).toHaveBeenCalledWith(NOWHERE_MESSAGE);
    onlyCalled(gone, 'error');
  });

  it('opens a stored session with its Agent for the label, and says an unknown one points nowhere', async () => {
    const to = landing();
    await landAppLink({ kind: 'session', sessionId: OTHER }, to);
    expect(to.findSession).toHaveBeenCalledWith(OTHER);
    expect(to.showAgentsPage).toHaveBeenCalledWith({ kind: 'session', sessionId: OTHER, tokenId: 't1', agentName: 'Claude' });
    onlyCalled(to, 'showAgentsPage');

    const gone = landing({ findSession: vi.fn(async () => null) });
    await landAppLink({ kind: 'session', sessionId: OTHER }, gone);
    expect(gone.error).toHaveBeenCalledWith(NOWHERE_MESSAGE);
    onlyCalled(gone, 'error');
  });

  it('opens All activity on a call', async () => {
    const to = landing();
    await landAppLink({ kind: 'call', callId: OTHER }, to);
    expect(to.showAgentsPage).toHaveBeenCalledWith({ kind: 'activity', callId: OTHER });
    onlyCalled(to, 'showAgentsPage');
  });

  it('says an invalid link points nowhere', async () => {
    const to = landing();
    await landAppLink({ kind: 'invalid' }, to);
    expect(to.error).toHaveBeenCalledWith(NOWHERE_MESSAGE);
    onlyCalled(to, 'error');
  });

  it('says a link points nowhere in fixed words that repeat nothing of the link', () => {
    expect(NOWHERE_MESSAGE).toBe("This L'Atelier link does not point to anything here.");
  });

  it('words the closed-Connection notice from the names alone', () => {
    expect(closedCollectionMessage('a', 'b.c')).toBe('Open the Connection to see a.b.c.');
  });
});
