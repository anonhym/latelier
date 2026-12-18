import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createRouter } from '../../electron/ipc/router';
import { registerAgentAccessChannels } from '../../electron/ipc/handlers/agentAccess';
import { registerNotesChannels } from '../../electron/ipc/handlers/notes';
import { IPC_CHANNELS, type Envelope } from '../../shared/ipc';
import { noteTrustBox, NOTE_TRUST_CONFIRMED } from '../../electron/agent/dialogCopy';
import { MAX_UNREVIEWED_PER_AGENT } from '../../electron/agent/noteDirectSave';
import { FamilyRepo } from '../../electron/db/repositories/FamilyRepo';
import { ReferenceRulesRepo } from '../../electron/db/repositories/ReferenceRulesRepo';
import { RowSummaryRepo } from '../../electron/db/repositories/RowSummaryRepo';
import { FamilyService } from '../../electron/services/FamilyService';
import { createAgentHarness, type AgentHarness } from '../helpers/agentHarness';
import { createReadFixture, type ReadFixture } from '../helpers/agentFixture';
import { connectAgent, envelopeBody, textOf, type AgentConnection } from '../helpers/agentSocket';
import { createIpcShim } from '../helpers/ipcShim';

interface ToolResult {
  content?: unknown;
  isError?: boolean;
}

describe('Save Notes without asking (X31 §6)', () => {
  let h: AgentHarness;
  let shim: ReturnType<typeof createIpcShim>;
  let conn: string;
  let tokenA: string;
  let tokenB: string;
  let a: AgentConnection;
  let b: AgentConnection;
  const open: AgentConnection[] = [];

  beforeEach(async () => {
    h = createAgentHarness();
    shim = createIpcShim();
    const router = createRouter(shim.ipcMain, () => true);
    registerAgentAccessChannels(router, h.svc);
    registerNotesChannels(router, h.notes);
    conn = randomUUID();
    h.addConnection(conn, 'prod', { shared: true, status: 'connected' });
    const ta = h.svc.addToken('laptop-claude');
    const tb = h.svc.addToken('ci-agent');
    tokenA = ta.info.id;
    tokenB = tb.info.id;
    const socketPath = await h.enable();
    a = await connectAgent(socketPath, ta.token, { name: 'claude-code', version: '1.0' });
    b = await connectAgent(socketPath, tb.token, { name: 'cursor', version: '2.0' });
    open.push(a, b);
  });

  afterEach(async () => {
    for (const c of open.splice(0)) await c.close().catch(() => undefined);
    await h.cleanup();
  });

  const invoke = <T>(channel: string, payload?: unknown): Promise<Envelope<T>> => shim.invoke<T>(channel, payload);
  async function ok<T>(channel: string, payload?: unknown): Promise<T> {
    const env = await invoke<T>(channel, payload);
    if (!env.ok) throw new Error(`${channel} failed: ${env.error.code} ${env.error.message}`);
    return env.data;
  }
  const trustColumn = (id: string) =>
    (h.tmp.db.prepare('SELECT save_notes_unreviewed AS v FROM agent_tokens WHERE id = ?').get(id) as { v: number }).v;
  const tokenInfo = (id: string) => h.svc.getState().tokens.find((t) => t.id === id)!;
  const trust = (id: string) => h.tokenRepo.setSaveNotesUnreviewed(id, true);
  const submit = (agent: AgentConnection, over: Record<string, unknown> = {}) =>
    agent.client.callTool({
      name: 'submit_notes',
      arguments: { connectionId: conn, database: 'shop', collection: 'orders', notes: [{ field: 'status', text: 'Where the order is.' }], ...over },
    }) as Promise<ToolResult>;
  const answerOf = (r: ToolResult) => {
    expect(r.isError, textOf(r)).toBeUndefined();
    return JSON.parse(envelopeBody(textOf(r))) as { results: Array<{ index: number; field?: string; status: string }>; proposalId?: string };
  };
  const statuses = (r: ToolResult) => answerOf(r).results.map((x) => x.status);
  const families = () => new FamilyService(new FamilyRepo(h.tmp.db), new ReferenceRulesRepo(h.tmp.db), new RowSummaryRepo(h.tmp.db), h.notes);
  const storedNotes = () => h.notesRepo.listUnreviewed();
  /** The Proposal's updatedAt as `list` shows it: what the user's decide carries. A made-up id has none. */
  const seen = (id: string) => h.noteProposalRepo.findById(id)?.updatedAt ?? '2026-01-01T00:00:00.000Z';
  const count = (table: string) => (h.tmp.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

  describe('turning it on', () => {
    it('is off for a new Agent, in the column and in the state', () => {
      expect(trustColumn(tokenA)).toBe(0);
      expect(tokenInfo(tokenA)).toMatchObject({ saveNotesUnreviewed: false, unreviewedNoteCount: 0 });
    });

    it('asks in main\u2019s own dialog: Cancel leaves it off, Allow turns it on', async () => {
      h.answers.push(0);
      expect(await ok(IPC_CHANNELS.agentAccessSetNoteTrust, { tokenId: tokenA, allow: true })).toEqual({ saveNotesUnreviewed: false, cancelled: true });
      expect(trustColumn(tokenA)).toBe(0);
      expect(h.boxes).toEqual([noteTrustBox('laptop-claude')]);
      expect(h.boxes[0]).toMatchObject({
        type: 'warning',
        buttons: ['Cancel', 'Allow'],
        defaultId: 0,
        cancelId: 0,
        message: 'Let laptop-claude save Notes without asking?',
        detail:
          'Its Notes take effect at once, on every connection of a family, and other Agents read them. They are marked Unreviewed until you keep, edit or delete them. A document it reads can influence what it writes.',
      });
      h.answers.push(NOTE_TRUST_CONFIRMED);
      expect(await ok(IPC_CHANNELS.agentAccessSetNoteTrust, { tokenId: tokenA, allow: true })).toEqual({ saveNotesUnreviewed: true });
      expect(trustColumn(tokenA)).toBe(1);
      expect(trustColumn(tokenB)).toBe(0);
      expect(h.states.at(-1)!.tokens.find((t) => t.id === tokenA)!.saveNotesUnreviewed).toBe(true);
    });

    it('turns it off without asking', async () => {
      trust(tokenA);
      expect(await ok(IPC_CHANNELS.agentAccessSetNoteTrust, { tokenId: tokenA, allow: false })).toEqual({ saveNotesUnreviewed: false });
      expect(h.boxes).toEqual([]);
      expect(trustColumn(tokenA)).toBe(0);
      expect(tokenInfo(tokenA).saveNotesUnreviewed).toBe(false);
    });

    it('turns nothing on once quit has begun while the dialog was open', async () => {
      let release!: () => void;
      h.dialogHold = new Promise<void>((r) => (release = r));
      h.answers.push(NOTE_TRUST_CONFIRMED);
      const pending = invoke(IPC_CHANNELS.agentAccessSetNoteTrust, { tokenId: tokenA, allow: true });
      await new Promise((r) => setTimeout(r, 20));
      for (const c of open.splice(0)) await c.close().catch(() => undefined);
      await h.svc.stop();
      release();
      expect(await pending).toEqual({ ok: true, data: { saveNotesUnreviewed: false, cancelled: true } });
      expect(trustColumn(tokenA)).toBe(0);
    });

    it('refuses an Agent revoked while the dialog was open, and an unknown one', async () => {
      let release!: () => void;
      h.dialogHold = new Promise<void>((r) => (release = r));
      h.answers.push(NOTE_TRUST_CONFIRMED);
      const pending = invoke(IPC_CHANNELS.agentAccessSetNoteTrust, { tokenId: tokenA, allow: true });
      await new Promise((r) => setTimeout(r, 20));
      h.svc.revokeToken(tokenA);
      release();
      expect(await pending).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
      h.dialogHold = null;
      expect(await invoke(IPC_CHANNELS.agentAccessSetNoteTrust, { tokenId: randomUUID(), allow: false })).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    });

    it('refuses a payload that is not exactly a token id and a flag', async () => {
      for (const payload of [
        { tokenId: tokenA },
        { tokenId: tokenA, allow: 'yes' },
        { tokenId: 'nope', allow: true },
        { tokenId: tokenA, allow: true, saveNotesUnreviewed: true },
        undefined,
      ]) {
        expect(await invoke(IPC_CHANNELS.agentAccessSetNoteTrust, payload), JSON.stringify(payload)).toMatchObject({ ok: false, error: { code: 'VALIDATION' } });
      }
      expect(h.boxes).toEqual([]);
      expect(trustColumn(tokenA)).toBe(0);
    });

    it('is set on no other channel: a saveNotesUnreviewed key changes nothing', async () => {
      const smuggled = { saveNotesUnreviewed: true };
      // Strict schemas refuse the extra key before anything runs.
      expect(await invoke(IPC_CHANNELS.agentAccessRenameToken, { id: tokenA, name: 'renamed', ...smuggled })).toMatchObject({ ok: false, error: { code: 'VALIDATION' } });
      expect(await invoke(IPC_CHANNELS.agentAccessConnectClient, { name: 'New', client: 'cursor', ...smuggled })).toMatchObject({ ok: false, error: { code: 'VALIDATION' } });
      expect(await invoke(IPC_CHANNELS.agentAccessCopySetup, { id: tokenA, client: 'cursor', ...smuggled })).toMatchObject({ ok: false, error: { code: 'VALIDATION' } });
      // The notes:* schemas are not strict: zod strips an unknown key instead of refusing it, so notes:set
      // saves the user's Note and nothing more, and the column stays as it was.
      await ok(IPC_CHANNELS.notesSet, { owner: { connectionId: conn }, dbName: 'shop', collection: 'orders', text: 'Orders.', tokenId: tokenA, ...smuggled });
      expect(h.tmp.db.prepare('SELECT save_notes_unreviewed AS v FROM agent_tokens ORDER BY id').all()).toEqual([{ v: 0 }, { v: 0 }]);
      expect(h.boxes).toEqual([]);
    });

    it('survives a regenerated token', () => {
      trust(tokenA);
      const { info } = h.svc.regenerateToken(tokenA);
      expect(info.saveNotesUnreviewed).toBe(true);
      expect(trustColumn(tokenA)).toBe(1);
    });
  });

  describe('a trusted Agent\u2019s save (X31 §6.2)', () => {
    it('saves for the Family when the Connection is in one, Unreviewed, with the Agent as author, and files nothing', async () => {
      const familyId = families().create({ name: 'Shop', memberIds: [conn] }).id;
      trust(tokenA);
      const r = answerOf(await submit(a));
      expect(r).toEqual({ results: [{ index: 0, field: 'status', status: 'saved' }] });
      expect(storedNotes().map((n) => [n.owner, n.field, n.text, n.reviewed, n.authorKind, n.authorTokenId, n.authorName])).toEqual([
        [{ familyId }, 'status', 'Where the order is.', false, 'agent', tokenA, 'laptop-claude'],
      ]);
      expect(count('agent_note_proposals')).toBe(0);
      expect(h.notesEvents.length).toBeGreaterThan(0);
      expect(tokenInfo(tokenA).unreviewedNoteCount).toBe(1);
    });

    it('saves for the Connection when it is in no Family', async () => {
      trust(tokenA);
      expect(statuses(await submit(a))).toEqual(['saved']);
      expect(storedNotes().map((n) => n.owner)).toEqual([{ connectionId: conn }]);
    });

    it('replaces its own Unreviewed Note in place', async () => {
      trust(tokenA);
      answerOf(await submit(a));
      expect(statuses(await submit(a, { notes: [{ field: 'status', text: 'Where the order is now.' }] }))).toEqual(['saved']);
      expect(storedNotes().map((n) => n.text)).toEqual(['Where the order is now.']);
    });

    it('falls back to a line over a reviewed Note, even one accepted from this Agent', async () => {
      trust(tokenA);
      h.notes.set({ owner: { connectionId: conn }, dbName: 'shop', collection: 'orders', field: 'status', text: 'The user wrote this.' });
      const r = answerOf(await submit(a));
      expect(r.results[0]!.status).toBe('waiting for the user');
      expect(r.proposalId).toEqual(expect.any(String));
      h.noteProposals.decide({ id: r.proposalId!, updatedAt: seen(r.proposalId!), acceptFields: ['status'], savedFor: 'connection' });
      expect(statuses(await submit(a, { notes: [{ field: 'status', text: 'Again, differently.' }] }))).toEqual(['waiting for the user']);
      expect(h.notes.effective(conn, 'shop', 'orders')[0]).toMatchObject({ text: 'Where the order is.', reviewed: true });
    });

    it('falls back to a line over another Agent\u2019s Unreviewed Note', async () => {
      trust(tokenA);
      trust(tokenB);
      expect(statuses(await submit(b))).toEqual(['saved']);
      expect(statuses(await submit(a, { notes: [{ field: 'status', text: 'Mine instead.' }] }))).toEqual(['waiting for the user']);
      expect(storedNotes().map((n) => [n.authorTokenId, n.text])).toEqual([[tokenB, 'Where the order is.']]);
    });

    it('falls back to a line where the user hid the Family Note, and never writes an Override', async () => {
      const familyId = families().create({ name: 'Shop', memberIds: [conn] }).id;
      const shared = h.notes.set({ owner: { familyId }, dbName: 'shop', collection: 'orders', field: 'status', text: 'Shared.' });
      h.notes.override({ connectionId: conn, sharedNoteId: shared.id, patch: { hidden: true } });
      trust(tokenA);
      expect(statuses(await submit(a))).toEqual(['waiting for the user']);
      expect(storedNotes()).toEqual([]);
    });

    it('falls back to a line over a stored Note whose text cannot be opened, in the Family or on the Connection, and never replaces it', async () => {
      const familyId = families().create({ name: 'Shop', memberIds: [conn] }).id;
      const family = h.notes.set({ owner: { familyId }, dbName: 'shop', collection: 'orders', field: 'status', text: 'Family wording.' });
      const own = h.notes.set({ owner: { connectionId: conn }, dbName: 'shop', collection: 'orders', field: 'total', text: 'Own wording.' });
      // A cell sealed under a key that is gone: the resolver cannot show it, but the row is still the user's.
      h.tmp.db.prepare("UPDATE notes SET body = x'00' WHERE id IN (?, ?)").run(family.id, own.id);
      expect(h.notes.effective(conn, 'shop', 'orders')).toEqual([]);
      trust(tokenA);
      expect(statuses(await submit(a, { notes: [{ field: 'status', text: 'Agent.' }, { field: 'total', text: 'Agent.' }] }))).toEqual([
        'waiting for the user',
        'waiting for the user',
      ]);
      const bodies = h.tmp.db.prepare('SELECT hex(body) AS b FROM notes ORDER BY id').all() as Array<{ b: string }>;
      expect(bodies).toEqual([{ b: '00' }, { b: '00' }]);
      expect(storedNotes()).toEqual([]);
    });

    it('falls back to a line once its own Connection Note would be left behind by a Family the Connection joined', async () => {
      trust(tokenA);
      expect(statuses(await submit(a))).toEqual(['saved']);
      families().create({ name: 'Shop', memberIds: [conn] });
      expect(statuses(await submit(a, { notes: [{ field: 'status', text: 'Reworded.' }] }))).toEqual(['waiting for the user']);
      expect(storedNotes().map((n) => [n.owner, n.text])).toEqual([[{ connectionId: conn }, 'Where the order is.']]);
    });

    it('stops at 200 Unreviewed Notes, counting the ones this call saves, but still replaces its own', async () => {
      trust(tokenA);
      for (let i = 0; i < MAX_UNREVIEWED_PER_AGENT - 2; i++) {
        h.notes.write({ connectionId: conn }, { dbName: 'shop', collection: 'bulk', field: `f${i}` }, 'Bulk.', {
          reviewed: false,
          authorKind: 'agent',
          authorTokenId: tokenA,
          authorName: 'laptop-claude',
        });
      }
      const r = answerOf(
        await submit(a, { notes: [{ field: 'a', text: 'A.' }, { field: 'b', text: 'B.' }, { field: 'c', text: 'C.' }] }),
      );
      expect(r.results.map((x) => x.status)).toEqual(['saved', 'saved', 'waiting for the user']);
      expect(tokenInfo(tokenA).unreviewedNoteCount).toBe(MAX_UNREVIEWED_PER_AGENT);
      expect(statuses(await submit(a, { notes: [{ field: 'a', text: 'A, reworded.' }, { field: 'd', text: 'D.' }] }))).toEqual([
        'saved',
        'waiting for the user',
      ]);
      expect(h.notesRepo.countUnreviewedByToken(tokenA)).toBe(MAX_UNREVIEWED_PER_AGENT);
    });

    it('saves nothing once trust is off again', async () => {
      trust(tokenA);
      await ok(IPC_CHANNELS.agentAccessSetNoteTrust, { tokenId: tokenA, allow: false });
      expect(statuses(await submit(a))).toEqual(['waiting for the user']);
      expect(storedNotes()).toEqual([]);
    });
  });

  describe('its Unreviewed Notes', () => {
    it('stay when trust is turned off and when the Agent is revoked, and one action deletes them all', async () => {
      trust(tokenA);
      answerOf(await submit(a, { notes: [{ field: 'a', text: 'A.' }, { field: 'b', text: 'B.' }] }));
      h.notes.set({ owner: { connectionId: conn }, dbName: 'shop', collection: 'orders', field: 'u', text: 'The user\u2019s.' });
      await ok(IPC_CHANNELS.agentAccessSetNoteTrust, { tokenId: tokenA, allow: false });
      expect(h.notesRepo.countUnreviewedByToken(tokenA)).toBe(2);
      h.svc.revokeToken(tokenA);
      expect(h.notesRepo.countUnreviewedByToken(tokenA)).toBe(2);
      expect(await ok(IPC_CHANNELS.notesDeleteUnreviewed, { tokenId: tokenA, count: 2 })).toEqual({ deleted: 2 });
      expect(h.notes.effective(conn, 'shop', 'orders').map((n) => n.field)).toEqual(['u']);
    });
  });
});

describe('what another Agent reads of an Unreviewed Note (X31 §6.3)', () => {
  let f: ReadFixture;

  afterEach(async () => {
    await f.cleanup();
  });

  it('reads it through describe_collection as unreviewed: true, with no author', async () => {
    f = await createReadFixture();
    await f.db.collection('orders').insertOne({ status: 'paid' } as never);
    f.h.tokenRepo.setSaveNotesUnreviewed(f.tokenId, true);
    const saved = (await f.call('submit_notes', { ...f.on('orders'), notes: [{ field: 'status', text: 'Payment state.' }] })) as { isError?: boolean };
    expect(saved.isError).toBeUndefined();
    const other = f.h.svc.addToken('second-agent');
    const reader = await connectAgent(f.socketPath, other.token, { name: 'reader', version: '1' });
    try {
      const r = (await reader.client.callTool({ name: 'describe_collection', arguments: f.on('orders') })) as ToolResult;
      expect(r.isError).toBeUndefined();
      const body = envelopeBody(textOf(r));
      const parsed = JSON.parse(body) as { sample: { fields: Array<{ path: string; note?: unknown }> } };
      expect(parsed.sample.fields.find((x) => x.path === 'status')!.note).toEqual({ text: 'Payment state.', unreviewed: true });
      expect(body).not.toMatch(/Claude Code|author|tokenId|origin/);
    } finally {
      await reader.close();
    }
  });
});
