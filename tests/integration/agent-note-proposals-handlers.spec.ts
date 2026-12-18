import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createRouter } from '../../electron/ipc/router';
import { registerAgentNoteProposalsChannels } from '../../electron/ipc/handlers/agentNoteProposals';
import { IPC_CHANNELS, type Envelope } from '../../shared/ipc';
import type { AgentNoteProposal } from '../../shared/types';
import { createAgentHarness, type AgentHarness } from '../helpers/agentHarness';
import { createIpcShim } from '../helpers/ipcShim';

describe('agentNoteProposals:* channels', () => {
  let h: AgentHarness;
  let shim: ReturnType<typeof createIpcShim>;
  let conn: string;
  let tokenId: string;

  beforeEach(() => {
    h = createAgentHarness();
    shim = createIpcShim();
    registerAgentNoteProposalsChannels(createRouter(shim.ipcMain, () => true), h.noteProposals);
    conn = randomUUID();
    h.addConnection(conn, 'prod', { shared: true, status: 'connected' });
    tokenId = h.svc.addToken('laptop-claude').info.id;
  });

  afterEach(async () => {
    await h.cleanup();
  });

  const invoke = <T>(channel: string, payload?: unknown): Promise<Envelope<T>> => shim.invoke<T>(channel, payload);
  async function ok<T>(channel: string, payload?: unknown): Promise<T> {
    const env = await invoke<T>(channel, payload);
    if (!env.ok) throw new Error(`${channel} failed: ${env.error.code} ${env.error.message}`);
    return env.data;
  }

  /** Files a Note Proposal the way submit_notes does, through the service the tool calls. */
  function file(collection = 'orders', fields: string[] = ['status', 'total']): string {
    const plan = h.noteProposals.submit(
      { sessionId: 's1', tokenId, tokenName: 'laptop-claude', clientName: 'claude-code' },
      { connectionId: conn, database: 'shop', collection, notes: fields.map((field, index) => ({ index, field, text: `About ${field}.` })) },
    );
    plan.commit!();
    plan.afterCommit!();
    return plan.proposalId!;
  }

  it('lists Proposals newest first with their lines, filtered by status, session and token', async () => {
    const first = file('orders');
    const second = file('customers', ['name']);
    const all = await ok<AgentNoteProposal[]>(IPC_CHANNELS.agentNoteProposalsList, {});
    expect(all.map((p) => p.id).sort((x, y) => x.localeCompare(y))).toEqual([first, second].sort((x, y) => x.localeCompare(y)));
    expect(all.find((p) => p.id === first)!.lines.map((l) => [l.field, l.text, l.status])).toEqual([
      ['status', 'About status.', 'pending'],
      ['total', 'About total.', 'pending'],
    ]);
    expect(await ok(IPC_CHANNELS.agentNoteProposalsList, { status: 'decided' })).toEqual([]);
    expect(await ok<AgentNoteProposal[]>(IPC_CHANNELS.agentNoteProposalsList, { tokenId })).toHaveLength(2);
    expect(await ok(IPC_CHANNELS.agentNoteProposalsList, { tokenId: randomUUID() })).toEqual([]);
    expect(await ok(IPC_CHANNELS.agentNoteProposalsList, { sessionId: randomUUID() })).toEqual([]);
  });

  it('lists every open Proposal even past the history cap, and cuts only decided history', async () => {
    const { NOTE_PROPOSAL_LIST_MAX } = await import('../../electron/db/repositories/AgentNoteProposalRepo');
    const total = NOTE_PROPOSAL_LIST_MAX + 5;
    for (let i = 0; i < total; i++) {
      h.noteProposalRepo.insert({
        id: randomUUID(), connectionId: conn, connectionName: 'prod', dbName: 'shop', collection: `c${i}`,
        tokenId, tokenName: 'laptop-claude', sessionId: null, clientName: null,
        createdAt: new Date(1_700_000_000_000 + i * 1000).toISOString(), expiresAt: new Date(1_800_000_000_000).toISOString(),
      });
    }
    const open = await ok<AgentNoteProposal[]>(IPC_CHANNELS.agentNoteProposalsList, { status: 'open' });
    expect(open).toHaveLength(total);
    expect(await ok<AgentNoteProposal[]>(IPC_CHANNELS.agentNoteProposalsList, {})).toHaveLength(NOTE_PROPOSAL_LIST_MAX);
  });

  it('refuses a list query with an unknown key or a bad value', async () => {
    for (const payload of [{ status: 'pending' }, { tokenId: 'nope' }, { sessionId: 'nope' }, { limit: 5 }, undefined]) {
      expect(await invoke(IPC_CHANNELS.agentNoteProposalsList, payload), JSON.stringify(payload)).toMatchObject({ ok: false, error: { code: 'VALIDATION' } });
    }
  });

  it('decides from the stored lines: the ticked ones become Notes, the rest are declined', async () => {
    const id = file();
    // The updatedAt the renderer sends back is the one `list` showed.
    const [shown] = await ok<AgentNoteProposal[]>(IPC_CHANNELS.agentNoteProposalsList, {});
    const updatedAt = shown!.updatedAt;
    expect(await ok(IPC_CHANNELS.agentNoteProposalsDecide, { id, updatedAt, acceptFields: ['status'], savedFor: 'connection' })).toEqual({ accepted: 1, declined: 1 });
    expect(h.notes.effective(conn, 'shop', 'orders').map((n) => [n.field, n.text, n.reviewed])).toEqual([['status', 'About status.', true]]);
    // A decided Proposal says so, apart from one that changed under the reviewer.
    expect(await invoke(IPC_CHANNELS.agentNoteProposalsDecide, { id, updatedAt, acceptFields: [], savedFor: 'connection' })).toMatchObject({ ok: false, error: { code: 'CONFLICT', details: { reason: 'decided' } } });
  });

  it('names a Proposal that changed since it was shown with its own reason', async () => {
    const id = file();
    expect(await invoke(IPC_CHANNELS.agentNoteProposalsDecide, { id, updatedAt: '2000-01-01T00:00:00.000Z', acceptFields: [], savedFor: 'connection' })).toMatchObject({ ok: false, error: { code: 'CONFLICT', details: { reason: 'changed' } } });
  });

  it('refuses a decide that carries text, an unknown owner, no id or no updatedAt, and names an unknown Proposal NOT_FOUND', async () => {
    const id = file();
    const updatedAt = h.noteProposalRepo.findById(id)!.updatedAt;
    for (const payload of [
      { id, updatedAt, acceptFields: ['status'], savedFor: 'connection', text: 'Injected.' },
      { id, updatedAt, acceptFields: ['status'], savedFor: 'everyone' },
      { id, updatedAt, acceptFields: 'status', savedFor: 'connection' },
      { updatedAt, acceptFields: [], savedFor: 'connection' },
      { id, acceptFields: ['status'], savedFor: 'connection' },
      { id, updatedAt: 'yesterday', acceptFields: ['status'], savedFor: 'connection' },
      // A field path is at most 255 characters, and a Proposal holds at most 200 lines. An unknown id, so only
      // the schema can answer VALIDATION here: past it the service would say NOT_FOUND.
      { id: randomUUID(), updatedAt, acceptFields: ['x'.repeat(256)], savedFor: 'connection' },
      { id: randomUUID(), updatedAt, acceptFields: Array.from({ length: 201 }, (_, i) => `f${i}`), savedFor: 'connection' },
    ]) {
      expect(await invoke(IPC_CHANNELS.agentNoteProposalsDecide, payload), JSON.stringify(payload).slice(0, 80)).toMatchObject({ ok: false, error: { code: 'VALIDATION' } });
    }
    expect(await invoke(IPC_CHANNELS.agentNoteProposalsDecide, { id: randomUUID(), updatedAt, acceptFields: [], savedFor: 'connection' })).toMatchObject({
      ok: false,
      error: { code: 'NOT_FOUND' },
    });
    expect(await invoke(IPC_CHANNELS.agentNoteProposalsDecide, { id, updatedAt, acceptFields: ['nope'], savedFor: 'connection' })).toMatchObject({
      ok: false,
      error: { code: 'VALIDATION' },
    });
    expect(await invoke(IPC_CHANNELS.agentNoteProposalsDecide, { id, updatedAt, acceptFields: [], savedFor: 'family' })).toMatchObject({ ok: false, error: { code: 'VALIDATION' } });
    expect(h.notes.effective(conn, 'shop', 'orders')).toEqual([]);
  });

  it('sets a Proposal aside and reopens it, each only from the state it applies to', async () => {
    const id = file();
    h.noteProposalEvents.length = 0;
    expect(await ok(IPC_CHANNELS.agentNoteProposalsLater, { id })).toEqual({ ok: true });
    expect(await invoke(IPC_CHANNELS.agentNoteProposalsLater, { id })).toMatchObject({ ok: false, error: { code: 'CONFLICT' } });
    expect(await ok(IPC_CHANNELS.agentNoteProposalsReopen, { id })).toEqual({ ok: true });
    expect(await invoke(IPC_CHANNELS.agentNoteProposalsReopen, { id })).toMatchObject({ ok: false, error: { code: 'CONFLICT' } });
    expect(h.noteProposalEvents).toEqual([
      { id, status: 'later' },
      { id, status: 'pending' },
    ]);
    for (const channel of [IPC_CHANNELS.agentNoteProposalsLater, IPC_CHANNELS.agentNoteProposalsReopen]) {
      expect(await invoke(channel, { id: 'nope' })).toMatchObject({ ok: false, error: { code: 'VALIDATION' } });
      expect(await invoke(channel, { id, extra: 1 })).toMatchObject({ ok: false, error: { code: 'VALIDATION' } });
      expect(await invoke(channel, { id: randomUUID() })).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    }
  });
});
