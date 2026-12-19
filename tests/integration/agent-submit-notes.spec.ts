import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { AgentNoteSubmitSummary } from '@shared/types';
import { createAgentHarness, type AgentHarness } from '../helpers/agentHarness';
import { connectAgent, envelopeBody, textOf, type AgentConnection } from '../helpers/agentSocket';
import { FamilyRepo } from '../../electron/db/repositories/FamilyRepo';
import { ReferenceRulesRepo } from '../../electron/db/repositories/ReferenceRulesRepo';
import { RowSummaryRepo } from '../../electron/db/repositories/RowSummaryRepo';
import { FamilyService } from '../../electron/services/FamilyService';
import { NOTHING_WAITING_TEXT } from '../../electron/agent/noteTools';
import { ConflictError, NotFoundError, ValidationError } from '../../electron/errors';

const DAY = 24 * 60 * 60 * 1000;

interface ToolResult {
  content?: unknown;
  isError?: boolean;
}

interface SubmitAnswer {
  results: Array<{ index: number; field?: string; status: string }>;
  proposalId?: string;
}

describe('submit_notes and Note Proposals (X31 §5.4, §5.5)', () => {
  let h: AgentHarness;
  let clock: number;
  let conn: string;
  let a: AgentConnection;
  let b: AgentConnection;
  let tokenA: string;
  let tokenB: string;
  const open: AgentConnection[] = [];

  beforeEach(async () => {
    clock = Date.parse('2026-12-01T10:00:00.000Z');
    h = createAgentHarness({ noteProposalsNow: () => clock });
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
    vi.restoreAllMocks();
    await h.cleanup();
  });

  const call = (agent: AgentConnection, name: string, args: Record<string, unknown>) =>
    agent.client.callTool({ name, arguments: args }) as Promise<ToolResult>;
  const submit = (agent: AgentConnection, over: Record<string, unknown> = {}) =>
    call(agent, 'submit_notes', { connectionId: conn, database: 'shop', collection: 'orders', notes: [{ field: 'status', text: 'Where the order is.' }], ...over });
  const answerOf = (r: ToolResult): SubmitAnswer => {
    expect(r.isError, textOf(r)).toBeUndefined();
    const lines = textOf(r).split('\n');
    // The first line is the app's meta line; the second is app-written too, outside the envelope.
    expect(lines[1]).toBe(NOTHING_WAITING_TEXT);
    return JSON.parse(envelopeBody(textOf(r))) as SubmitAnswer;
  };
  const codeOf = (r: ToolResult) => textOf(r).split(':')[0];
  /** The Proposal's updatedAt as `list` shows it: what the user's decide carries. A made-up id has none. */
  const seen = (id: string) => h.noteProposalRepo.findById(id)?.updatedAt ?? '2026-01-01T00:00:00.000Z';
  const count = (table: string) => (h.tmp.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  const logRows = () =>
    h.tmp.db.prepare("SELECT tool, outcome, doc_count, token_id FROM agent_read_log WHERE tool = 'submit_notes' ORDER BY ts, rowid").all() as Array<{
      tool: string;
      outcome: string;
      doc_count: number;
      token_id: string;
    }>;
  const families = () => new FamilyService(new FamilyRepo(h.tmp.db), new ReferenceRulesRepo(h.tmp.db), new RowSummaryRepo(h.tmp.db), h.notes);
  const notesOn = (collection = 'orders') => h.notes.effective(conn, 'shop', collection);

  describe('by default', () => {
    it('files one pending Note Proposal per Agent and collection, and writes no Note', async () => {
      const r = answerOf(await submit(a, { notes: [{ text: 'Orders placed online.' }, { field: 'status', text: ' Where the order is. ' }] }));
      expect(r.results).toEqual([
        { index: 0, status: 'waiting for the user' },
        { index: 1, field: 'status', status: 'waiting for the user' },
      ]);
      expect(count('notes')).toBe(0);
      const [p, ...rest] = h.noteProposals.list({});
      expect(rest).toEqual([]);
      expect(p).toMatchObject({
        id: r.proposalId,
        status: 'pending',
        connectionId: conn,
        connectionName: 'prod',
        dbName: 'shop',
        collection: 'orders',
        tokenId: tokenA,
        tokenName: 'laptop-claude',
        clientName: 'claude-code',
        createdAt: '2026-12-01T10:00:00.000Z',
        expiresAt: '2026-12-31T10:00:00.000Z',
        familyId: null,
      });
      expect(p!.lines.map((l) => [l.field, l.text, l.status, l.noteId, l.current])).toEqual([
        ['', 'Orders placed online.', 'pending', null, null],
        ['status', 'Where the order is.', 'pending', null, null],
      ]);
      expect(h.noteProposalEvents).toEqual([{ id: r.proposalId, status: 'pending' }]);
      expect(h.notesEvents).toEqual([]);
    });

    it('seals each line: the stored body holds no text', async () => {
      answerOf(await submit(a, { notes: [{ field: 'status', text: 'Distinctive wording here.' }] }));
      const { body } = h.tmp.db.prepare('SELECT body FROM agent_note_proposal_lines').get() as { body: Buffer };
      expect(Buffer.isBuffer(body)).toBe(true);
      expect(body.toString('utf8')).not.toContain('Distinctive');
    });

    it('updates the open Proposal on a repeat: one row, the line text replaced in place, the 30 days restarted', async () => {
      const first = answerOf(await submit(a));
      const lineId = h.noteProposals.list({})[0]!.lines[0]!.id;
      clock += 5 * DAY;
      const second = answerOf(await submit(a, { notes: [{ field: 'status', text: 'Where the order is now.' }, { field: 'total', text: 'In cents.' }] }));
      expect(second.proposalId).toBe(first.proposalId);
      expect(count('agent_note_proposals')).toBe(1);
      const [p] = h.noteProposals.list({});
      expect(p).toMatchObject({ updatedAt: '2026-12-06T10:00:00.000Z', expiresAt: '2027-01-05T10:00:00.000Z', createdAt: '2026-12-01T10:00:00.000Z' });
      expect(p!.lines.map((l) => [l.id === lineId, l.field, l.text])).toEqual([
        [true, 'status', 'Where the order is now.'],
        [false, 'total', 'In cents.'],
      ]);
      expect(h.noteProposalEvents).toEqual([
        { id: first.proposalId, status: 'pending' },
        { id: first.proposalId, status: 'pending' },
      ]);
    });

    it('keeps another Agent, another collection and the database apart, each in a Proposal of its own', async () => {
      const mine = answerOf(await submit(a)).proposalId;
      const theirs = answerOf(await submit(b)).proposalId;
      const customers = answerOf(await submit(a, { collection: 'customers' })).proposalId;
      const db = answerOf(await submit(a, { collection: undefined, notes: [{ text: 'The shop.' }] })).proposalId;
      expect(new Set([mine, theirs, customers, db]).size).toBe(4);
      expect(h.noteProposals.list({ tokenId: tokenA }).map((p) => p.collection).sort((x, y) => x.localeCompare(y))).toEqual(['', 'customers', 'orders']);
    });

    it('answers unchanged for a Note the target already holds, and files nothing for it', async () => {
      h.notes.set({ owner: { connectionId: conn }, dbName: 'shop', collection: 'orders', field: 'status', text: 'Where the order is.' });
      const r = answerOf(await submit(a, { notes: [{ field: 'status', text: '  Where the order is.' }] }));
      expect(r).toEqual({ results: [{ index: 0, field: 'status', status: 'unchanged' }] });
      expect(count('agent_note_proposals')).toBe(0);
      expect(h.noteProposalEvents).toEqual([]);
    });
  });

  describe('checks in X31 §5.4 order', () => {
    const deniedAndBad = { database: 'admin', notes: [{ field: '$x', text: 'mail ann@example.com' }] };

    it('1: refuses a Connection that is not shared, or not open, before anything else', async () => {
      h.statuses.set(conn, 'disconnected');
      expect(codeOf(await submit(a, deniedAndBad))).toBe('NOT_OPEN');
      h.connRepo.setShared(conn, false);
      expect(codeOf(await submit(a, deniedAndBad))).toBe('NOT_SHARED');
      expect(codeOf(await submit(a, { connectionId: randomUUID() }))).toBe('NOT_SHARED');
      expect(count('agent_note_proposals')).toBe(0);
    });

    it('2: refuses a §7.4 namespace before a bad item', async () => {
      expect(codeOf(await submit(a, deniedAndBad))).toBe('NAMESPACE_DENIED');
      expect(codeOf(await submit(a, { collection: 'system.views', notes: [{ field: '$x', text: '' }] }))).toBe('NAMESPACE_DENIED');
      expect(codeOf(await submit(a, { database: 'local' }))).toBe('NAMESPACE_DENIED');
    });

    it('3: refuses a malformed item before the value scan, naming the argument', async () => {
      const r = await submit(a, { notes: [{ text: 'mail ann@example.com' }, { field: 'a..b', text: 'ok' }] });
      expect(textOf(r)).toMatch(/^INVALID_INPUT: notes\[1\]\.field: a field path has an empty segment\./);
    });

    it('4: refuses a value before the cap, and names the line and the kind, never the value', async () => {
      for (let i = 0; i < 20; i++) answerOf(await submit(a, { collection: `c${i}` }));
      const r = await submit(a, { collection: 'c20', notes: [{ field: 'ok', text: 'Fine.' }, { field: 'email', text: 'For example ann@example.com.' }] });
      expect(textOf(r)).toBe(
        'NOTE_HAS_VALUE: These Notes hold what looks like a value copied from the data: notes[1].text: an email address. Notes, and the names and field paths they sit on, describe data and must not contain it. Nothing was saved or proposed.',
      );
      expect(count('agent_note_proposals')).toBe(20);
    });

    it('4: scans the field path and the collection name too', async () => {
      expect(textOf(await submit(a, { notes: [{ field: 'x.ann@example.com', text: 'Fine.' }] }))).toMatch(/^NOTE_HAS_VALUE: .*notes\[0\]\.field: an email address\. /);
      expect(textOf(await submit(a, { collection: 'card_4111111111111111' }))).toMatch(/^NOTE_HAS_VALUE: .*: collection: a long number\. /);
      expect(textOf(await submit(a, { collection: 'card_4111111111111111' }))).not.toContain('4111111111111111');
      expect(count('agent_note_proposals')).toBe(0);
    });

    it.each([
      ['fullwidth digits', {}, 'Card \uFF14\uFF11\uFF11\uFF11\uFF11\uFF11\uFF11\uFF11\uFF11.', 'notes[0].text: a long number'],
      ['a fullwidth @', {}, 'Ask ann\uFF20example.com.', 'notes[0].text: an email address'],
      ['a one-dot leader as the dot', {}, 'Ask ann@example\u2024com.', 'notes[0].text: an email address'],
      ['Arabic-Indic digits', {}, 'Phone \u0665\u0665\u0665\u0661\u0662\u0663\u0664\u0665\u0666.', 'notes[0].text: a long number'],
      ['combining marks between digits', {}, 'Card 4\u03011\u03011\u03011\u03011\u03011\u03011\u03011\u03011.', 'notes[0].text: a long number'],
      ['a Hangul filler between digits', {}, 'Card 4111\u316411111.', 'notes[0].text: a long number'],
      ['a value split across the names', { database: 'ann@example', collection: 'com' }, 'Fine.', 'database + collection + notes[0].field: an email address'],
      ['a value split across the path and the text', { notes: [{ field: 'owner.ann@example', text: '.com is who to ask.' }] }, null, 'notes[0].field + notes[0].text: an email address'],
    ] as const)('4: refuses a value hidden by %s, quoting none of it', async (_name, over, text, finding) => {
      const r = await submit(a, text === null ? over : { ...over, notes: [{ field: 'status', text }] });
      expect(codeOf(r)).toBe('NOTE_HAS_VALUE');
      expect(textOf(r)).toContain(`: ${finding}. `);
      for (const piece of ['4111', 'ann', '5551']) expect(textOf(r)).not.toContain(piece);
      expect(count('agent_note_proposals') + count('notes')).toBe(0);
    });

    it('5: caps an Agent at 20 open Note Proposals, but still adds lines to an open one', async () => {
      for (let i = 0; i < 20; i++) answerOf(await submit(a, { collection: `c${i}` }));
      const refused = await submit(a, { collection: 'c20' });
      expect(textOf(refused)).toBe(
        'PROPOSAL_LIMIT: This Agent already has 20 open Note Proposals. Add to one of them (the same database or collection), or wait until the user decides some.',
      );
      expect(answerOf(await submit(a, { collection: 'c3', notes: [{ field: 'more', text: 'More.' }] })).proposalId).toEqual(expect.any(String));
      // Another Agent has a cap of its own.
      answerOf(await submit(b, { collection: 'c20' }));
      expect(h.noteProposals.list({ tokenId: tokenB })).toHaveLength(1);
      // A decided Proposal no longer counts.
      const decided = h.noteProposals.list({ tokenId: tokenA, status: 'open' })[0]!;
      h.noteProposals.decide({ id: decided.id, updatedAt: seen(decided.id), acceptFields: [], savedFor: 'connection' });
      answerOf(await submit(a, { collection: 'c20' }));
      expect(count('agent_note_proposals')).toBe(22);
    });
    it('5: caps a Note Proposal at 200 lines: a new field past it is refused, new text for a field it holds is not', async () => {
      const fields = Array.from({ length: 200 }, (_, i) => `f${i}`);
      for (let i = 0; i < 200; i += 50) {
        answerOf(await submit(a, { notes: fields.slice(i, i + 50).map((field) => ({ field, text: 'About it.' })) }));
      }
      expect(count('agent_note_proposal_lines')).toBe(200);
      const refused = await submit(a, { notes: [{ field: 'f0', text: 'Reworded.' }, { field: 'f200', text: 'One more.' }] });
      expect(textOf(refused)).toBe(
        'PROPOSAL_LIMIT: This Note Proposal already holds 200 lines, the most one can hold. Submit new text for fields it already has, or wait until the user decides it.',
      );
      // Refused whole: the line it would also have replaced keeps its text.
      expect(h.noteProposals.list({})[0]!.lines.find((l) => l.field === 'f0')!.text).toBe('About it.');
      expect(answerOf(await submit(a, { notes: [{ field: 'f199', text: 'Reworded.' }] })).results.map((r) => r.status)).toEqual(['waiting for the user']);
      expect(count('agent_note_proposal_lines')).toBe(200);
    });

    it('expires only the submitting Agent\u2019s Proposals on the way: another Agent\u2019s waits for its own call or a listing', async () => {
      const mine = answerOf(await submit(a, { collection: 'mine' })).proposalId!;
      const theirs = answerOf(await submit(b, { collection: 'theirs' })).proposalId!;
      clock += 31 * DAY;
      answerOf(await submit(a, { collection: 'next' }));
      expect(h.noteProposalRepo.findById(mine)!.status).toBe('expired');
      expect(h.noteProposalRepo.findById(theirs)!.status).toBe('pending');
      h.noteProposals.list({});
      expect(h.noteProposalRepo.findById(theirs)!.status).toBe('expired');
    });
  });

  describe('the Read Log', () => {
    it('writes one row per call, refused ones included, with the number of items', async () => {
      answerOf(await submit(a, { notes: [{ field: 'a', text: 'A.' }, { field: 'b', text: 'B.' }] }));
      await submit(a, { notes: [{ text: 'call 123456789' }] });
      await submit(a, { database: 'admin' });
      await submit(a, { notes: [{ field: '', text: 'x' }] });
      expect(logRows()).toEqual([
        { tool: 'submit_notes', outcome: 'ok', doc_count: 2, token_id: tokenA },
        { tool: 'submit_notes', outcome: 'NOTE_HAS_VALUE', doc_count: 0, token_id: tokenA },
        { tool: 'submit_notes', outcome: 'NAMESPACE_DENIED', doc_count: 0, token_id: tokenA },
        { tool: 'submit_notes', outcome: 'INVALID_INPUT', doc_count: 0, token_id: tokenA },
      ]);
    });

    it('keeps the value out of the stored error, which is sealed', async () => {
      await submit(a, { notes: [{ field: 'phone', text: 'Like 555123456789.' }] });
      const [row] = h.readLogRepo.listCalls({ limit: 50, outcome: 'refused' });
      expect(row!.errorMessage).toContain('notes[0].text: a long number');
      expect(row!.errorMessage).not.toContain('555123456789');
      const raw = h.tmp.db.prepare('SELECT error_message, request_json FROM agent_read_log').get() as { error_message: Buffer; request_json: Buffer };
      expect(raw.error_message.toString('utf8')).not.toContain('a long number');
    });

    it('stores what the call did per item, sealed, and reads it back on the call', async () => {
      h.notes.set({ owner: { connectionId: conn }, dbName: 'shop', collection: 'orders', field: 'same', text: 'Same.' });
      const r = answerOf(await submit(a, { notes: [{ field: 'secret.path', text: 'New.' }, { field: 'same', text: 'Same.' }] }));
      const [row] = h.readLogRepo.listCalls({ limit: 50, outcome: 'ok', tool: 'submit_notes' });
      expect(row!.resultSummary).toEqual<AgentNoteSubmitSummary>({
        items: [
          { field: 'secret.path', status: 'waiting for the user' },
          { field: 'same', status: 'unchanged' },
        ],
        proposalId: r.proposalId!,
      });
      const raw = h.tmp.db.prepare("SELECT result_summary FROM agent_read_log WHERE tool = 'submit_notes'").get() as { result_summary: Buffer };
      expect(raw.result_summary.toString('utf8')).not.toContain('secret.path');
      // A summary read opens no sealed column.
      expect(h.readLogRepo.listCalls({ limit: 50, outcome: 'ok', tool: 'submit_notes', fields: 'summary' })[0]!.resultSummary).toBeNull();
      // Every other tool's row has none.
      await call(a, 'get_proposal', { proposalId: r.proposalId });
      expect(h.readLogRepo.listCalls({ limit: 50, outcome: 'ok', tool: 'get_proposal' })[0]!.resultSummary).toBeNull();
    });

    it('writes a Proposal, its lines or a Note only with the call\u2019s row: a row that cannot be written leaves none, and announces nothing', async () => {
      const failInsert = () =>
        vi.spyOn(h.readLogRepo, 'insert').mockImplementation(() => {
          throw new Error('disk I/O error');
        });
      let insert = failInsert();
      expect(codeOf(await submit(a))).toBe('INTERNAL');
      expect(count('agent_note_proposals')).toBe(0);
      expect(count('agent_note_proposal_lines')).toBe(0);
      expect(h.noteProposalEvents).toEqual([]);
      insert.mockRestore();
      const id = answerOf(await submit(a)).proposalId;
      insert = failInsert();
      clock += DAY;
      expect(codeOf(await submit(a, { notes: [{ field: 'status', text: 'Replaced.' }, { field: 'b', text: 'B.' }] }))).toBe('INTERNAL');
      const [p] = h.noteProposals.list({});
      expect(p!.lines.map((l) => [l.field, l.text])).toEqual([['status', 'Where the order is.']]);
      expect(p!.updatedAt).toBe('2026-12-01T10:00:00.000Z');
      // A trusted save is held to the same row.
      h.tokenRepo.setSaveNotesUnreviewed(tokenA, true);
      expect(codeOf(await submit(a, { collection: 'fresh' }))).toBe('INTERNAL');
      expect(count('notes')).toBe(0);
      expect(h.notesEvents).toEqual([]);
      expect(h.noteProposalEvents).toEqual([{ id, status: 'pending' }]);
      insert.mockRestore();
    });

    it('records a call whose write throws as INTERNAL on a row of its own, after the write rolled back', async () => {
      const upsert = vi.spyOn(h.noteProposalRepo, 'upsertLine').mockImplementation(() => {
        throw new Error('disk I/O error');
      });
      expect(codeOf(await submit(a))).toBe('INTERNAL');
      upsert.mockRestore();
      expect(count('agent_note_proposals') + count('agent_note_proposal_lines')).toBe(0);
      expect(h.noteProposalEvents).toEqual([]);
      const rows = h.readLogRepo.listCalls({ limit: 50, outcome: 'all', tool: 'submit_notes' });
      expect(rows.map((r) => [r.outcome, r.docCount, r.resultSummary])).toEqual([['INTERNAL', 0, null]]);
    });
  });

  describe('get_proposal', () => {
    it('answers the filer with the status and each line, never a Note text', async () => {
      const id = answerOf(await submit(a, { notes: [{ text: 'Orders.' }, { field: 'status', text: 'Distinctive.' }] })).proposalId!;
      const r = await call(a, 'get_proposal', { proposalId: id });
      expect(r.isError).toBeUndefined();
      expect(JSON.parse(envelopeBody(textOf(r)))).toEqual({
        proposalId: id,
        kind: 'notes',
        status: 'pending',
        lines: [
          { field: '', status: 'pending' },
          { field: 'status', status: 'pending' },
        ],
      });
      expect(textOf(r)).not.toContain('Distinctive');
      h.noteProposals.decide({ id, updatedAt: seen(id), acceptFields: ['status'], savedFor: 'connection' });
      expect(JSON.parse(envelopeBody(textOf(await call(a, 'get_proposal', { proposalId: id }))))).toMatchObject({
        status: 'decided',
        lines: [
          { field: '', status: 'declined' },
          { field: 'status', status: 'accepted' },
        ],
      });
    });

    it('refuses another Agent exactly as it refuses an id that does not exist', async () => {
      const id = answerOf(await submit(a)).proposalId!;
      const other = await call(b, 'get_proposal', { proposalId: id });
      const unknown = await call(b, 'get_proposal', { proposalId: randomUUID() });
      expect(codeOf(other)).toBe('INVALID_INPUT');
      expect(textOf(other).split('\n')[0]).toBe(textOf(unknown).split('\n')[0]);
      expect(textOf(other)).toBe(
        'INVALID_INPUT: proposalId: is not a Proposal this Agent filed. The proposalId that propose_reference_rule or submit_notes returned is accepted.',
      );
    });
  });

  describe('deciding (X31 §5.5)', () => {
    it('saves the ticked lines for the Family, reviewed, with the Agent as author, and declines the rest', async () => {
      const familyId = families().create({ name: 'Shop', memberIds: [conn] }).id;
      const id = answerOf(await submit(a, { notes: [{ text: 'Orders.' }, { field: 'status', text: 'Where.' }, { field: 'total', text: 'Cents.' }] })).proposalId!;
      expect(h.noteProposals.list({})[0]!.familyId).toBe(familyId);
      h.noteProposalEvents.length = 0;
      h.notesEvents.length = 0;
      expect(h.noteProposals.decide({ id, updatedAt: seen(id), acceptFields: ['', 'status'], savedFor: 'family' })).toEqual({ accepted: 2, declined: 1 });
      const saved = notesOn();
      expect(saved.map((n) => [n.field, n.text, n.origin, n.reviewed, n.authorKind, n.authorTokenId, n.authorName])).toEqual([
        ['', 'Orders.', 'shared', true, 'agent', tokenA, 'laptop-claude'],
        ['status', 'Where.', 'shared', true, 'agent', tokenA, 'laptop-claude'],
      ]);
      const [p] = h.noteProposals.list({ status: 'decided' });
      expect(p).toMatchObject({ id, status: 'decided', decidedAt: '2026-12-01T10:00:00.000Z' });
      expect(p!.lines.map((l) => [l.field, l.status, l.noteId])).toEqual([
        ['', 'accepted', saved[0]!.id],
        ['status', 'accepted', saved[1]!.id],
        ['total', 'declined', null],
      ]);
      expect(h.noteProposalEvents).toEqual([{ id, status: 'decided' }]);
      expect(h.notesEvents.length).toBeGreaterThan(0);
    });

    it('saves for the Connection, and writes an Override when a shared Note is replaced for one Connection', async () => {
      const familyId = families().create({ name: 'Shop', memberIds: [conn] }).id;
      const shared = h.notes.set({ owner: { familyId }, dbName: 'shop', collection: 'orders', field: 'status', text: 'Shared wording.' });
      const id = answerOf(await submit(a, { notes: [{ field: 'status', text: 'This Connection only.' }] })).proposalId!;
      expect(h.noteProposals.list({})[0]!.lines[0]!.current).toEqual({ text: 'Shared wording.', origin: 'shared', reviewed: true });
      expect(h.noteProposals.decide({ id, updatedAt: seen(id), acceptFields: ['status'], savedFor: 'connection' })).toEqual({ accepted: 1, declined: 0 });
      const [n] = notesOn();
      expect(n).toMatchObject({ text: 'This Connection only.', origin: 'override', sharedNoteId: shared.id, owner: { connectionId: conn } });
      expect(h.notes.listFamilyNotes(familyId).map((x) => x.text)).toEqual(['Shared wording.']);
    });

    it('refuses a decide on a Proposal changed since the user saw it, even in the same millisecond, and writes nothing', async () => {
      const id = answerOf(await submit(a, { notes: [{ field: 'status', text: 'What the user read.' }] })).proposalId!;
      const shown = h.noteProposals.list({})[0]!;
      // The Agent replaces the line's text after the listing; the clock has not moved.
      answerOf(await submit(a, { notes: [{ field: 'status', text: 'Something the user never saw.' }] }));
      expect(h.noteProposalRepo.findById(id)!.updatedAt).not.toBe(shown.updatedAt);
      expect(() => h.noteProposals.decide({ id, updatedAt: shown.updatedAt, acceptFields: ['status'], savedFor: 'connection' })).toThrow(ConflictError);
      expect(count('notes')).toBe(0);
      const after = h.noteProposals.list({})[0]!;
      expect([after.status, after.lines.map((l) => [l.text, l.status])]).toEqual(['pending', [['Something the user never saw.', 'pending']]]);
      // Listed again, the user decides on what they now see.
      expect(h.noteProposals.decide({ id, updatedAt: after.updatedAt, acceptFields: ['status'], savedFor: 'connection' })).toEqual({ accepted: 1, declined: 0 });
      expect(notesOn().map((n) => n.text)).toEqual(['Something the user never saw.']);
    });

    describe('what each line shows beside the Family (X31 §5.5)', () => {
      const lineOf = () => {
        const [p] = h.noteProposals.list({});
        return { proposal: p!.suggestedSavedFor, line: p!.lines[0]! };
      };
      const shape = (r: ReturnType<typeof lineOf>) => ({
        proposal: r.proposal,
        current: r.line.current,
        familyCurrent: r.line.familyCurrent,
        suggested: r.line.suggestedSavedFor,
      });

      it('a Connection in no Family: nothing beside it, saved for the Connection', async () => {
        answerOf(await submit(a));
        expect(shape(lineOf())).toEqual({ proposal: 'connection', current: null, familyCurrent: null, suggested: 'connection' });
      });

      it('a shared Note only: the Family is what the Connection shows, saved for the Family', async () => {
        const familyId = families().create({ name: 'Shop', memberIds: [conn] }).id;
        h.notes.set({ owner: { familyId }, dbName: 'shop', collection: 'orders', field: 'status', text: 'Shared wording.' });
        answerOf(await submit(a));
        expect(shape(lineOf())).toEqual({
          proposal: 'family',
          current: { text: 'Shared wording.', origin: 'shared', reviewed: true },
          familyCurrent: null,
          suggested: 'family',
        });
      });

      it('an Override: the Family\u2019s text is shown beside the Connection\u2019s, saved for the Connection', async () => {
        const familyId = families().create({ name: 'Shop', memberIds: [conn] }).id;
        h.notes.set({ owner: { familyId }, dbName: 'shop', collection: 'orders', field: 'status', text: 'Shared wording.' });
        h.notes.set({ owner: { connectionId: conn }, dbName: 'shop', collection: 'orders', field: 'status', text: 'Local wording.' });
        answerOf(await submit(a));
        expect(shape(lineOf())).toEqual({
          proposal: 'connection',
          current: { text: 'Local wording.', origin: 'override', reviewed: true },
          familyCurrent: { text: 'Shared wording.', reviewed: true },
          suggested: 'connection',
        });
      });

      it('a hidden Note: nothing shows on the Connection, the Family\u2019s text is still shown, saved for the Connection', async () => {
        const familyId = families().create({ name: 'Shop', memberIds: [conn] }).id;
        const shared = h.notes.set({ owner: { familyId }, dbName: 'shop', collection: 'orders', field: 'status', text: 'Shared wording.' });
        h.notes.override({ connectionId: conn, sharedNoteId: shared.id, patch: { hidden: true } });
        answerOf(await submit(a));
        expect(shape(lineOf())).toEqual({
          proposal: 'connection',
          current: null,
          familyCurrent: { text: 'Shared wording.', reviewed: true },
          suggested: 'connection',
        });
      });

      it('a Connection\u2019s own Note with no Family Note: saved for the Connection, since a Family Note would not show there', async () => {
        families().create({ name: 'Shop', memberIds: [conn] });
        h.notes.set({ owner: { connectionId: conn }, dbName: 'shop', collection: 'orders', field: 'status', text: 'Mine.' });
        answerOf(await submit(a));
        expect(shape(lineOf())).toEqual({
          proposal: 'connection',
          current: { text: 'Mine.', origin: 'local', reviewed: true },
          familyCurrent: null,
          suggested: 'connection',
        });
      });

      it('suggests the Family for the Proposal only when every pending line does', async () => {
        families().create({ name: 'Shop', memberIds: [conn] });
        h.notes.set({ owner: { connectionId: conn }, dbName: 'shop', collection: 'orders', field: 'status', text: 'Mine.' });
        answerOf(await submit(a, { notes: [{ field: 'status', text: 'New.' }, { field: 'total', text: 'Cents.' }] }));
        const [p] = h.noteProposals.list({});
        expect([p!.suggestedSavedFor, p!.lines.map((l) => [l.field, l.suggestedSavedFor])]).toEqual([
          'connection',
          [
            ['status', 'connection'],
            ['total', 'family'],
          ],
        ]);
      });
    });

    it('declines every line on Decline all, and writes nothing', async () => {
      const id = answerOf(await submit(a, { notes: [{ field: 'a', text: 'A.' }, { field: 'b', text: 'B.' }] })).proposalId!;
      expect(h.noteProposals.decide({ id, updatedAt: seen(id), acceptFields: [], savedFor: 'connection' })).toEqual({ accepted: 0, declined: 2 });
      expect(count('notes')).toBe(0);
    });

    it('refuses a Proposal no longer open, a field that is not a line, a Family the Connection is not in, and an unknown id', async () => {
      const id = answerOf(await submit(a)).proposalId!;
      expect(() => h.noteProposals.decide({ id, updatedAt: seen(id), acceptFields: ['nope'], savedFor: 'connection' })).toThrow(ValidationError);
      expect(() => h.noteProposals.decide({ id, updatedAt: seen(id), acceptFields: ['status'], savedFor: 'family' })).toThrow(ValidationError);
      expect(() => h.noteProposals.decide({ id: randomUUID(), updatedAt: seen(randomUUID()), acceptFields: [], savedFor: 'connection' })).toThrow(NotFoundError);
      expect(count('notes')).toBe(0);
      h.noteProposals.decide({ id, updatedAt: seen(id), acceptFields: ['status'], savedFor: 'connection' });
      expect(() => h.noteProposals.decide({ id, updatedAt: seen(id), acceptFields: ['status'], savedFor: 'connection' })).toThrow(ConflictError);
      expect(count('notes')).toBe(1);
    });

    it('is the only path from a Proposal to a Note: a Proposal set aside, reopened or expired writes none', async () => {
      const id = answerOf(await submit(a)).proposalId!;
      h.noteProposals.later(id);
      expect(h.noteProposals.list({})[0]!.status).toBe('later');
      expect(() => h.noteProposals.later(id)).toThrow(ConflictError);
      h.noteProposals.reopen(id);
      expect(() => h.noteProposals.reopen(id)).toThrow(ConflictError);
      clock += 31 * DAY;
      expect(h.noteProposals.list({})[0]!.status).toBe('expired');
      expect(() => h.noteProposals.decide({ id, updatedAt: seen(id), acceptFields: ['status'], savedFor: 'connection' })).toThrow(ConflictError);
      expect(count('notes')).toBe(0);
    });
  });

  describe('the app\u2019s own moves', () => {
    it('expires a Proposal 30 days after its last touch, and the next submit opens a new one', async () => {
      const first = answerOf(await submit(a)).proposalId;
      clock += 29 * DAY;
      answerOf(await submit(a, { notes: [{ field: 'b', text: 'B.' }] }));
      clock += 29 * DAY;
      expect(h.noteProposals.list({})[0]!.status).toBe('pending');
      clock += 2 * DAY;
      const second = answerOf(await submit(a)).proposalId;
      expect(second).not.toBe(first);
      expect(h.noteProposals.list({}).map((p) => [p.id, p.status])).toEqual([
        [second, 'pending'],
        [first, 'expired'],
      ]);
    });

    it('expires a Proposal whose Connection was deleted', async () => {
      answerOf(await submit(a));
      h.connRepo.deleteById(conn);
      expect(h.noteProposals.list({})[0]).toMatchObject({ status: 'expired', familyId: null });
    });

    it('marks a line obsolete once the visible Note says the same, and decides a Proposal left with none pending', async () => {
      const id = answerOf(await submit(a, { notes: [{ field: 'a', text: 'A.' }, { field: 'b', text: 'B.' }] })).proposalId!;
      h.notes.set({ owner: { connectionId: conn }, dbName: 'shop', collection: 'orders', field: 'a', text: 'A.' });
      expect(h.noteProposals.list({})[0]!.lines.map((l) => [l.field, l.status])).toEqual([
        ['a', 'obsolete'],
        ['b', 'pending'],
      ]);
      h.notes.set({ owner: { connectionId: conn }, dbName: 'shop', collection: 'orders', field: 'b', text: ' B.' });
      expect(h.noteProposals.list({})[0]).toMatchObject({ id, status: 'decided' });
      expect(JSON.parse(envelopeBody(textOf(await call(a, 'get_proposal', { proposalId: id }))))).toMatchObject({ status: 'decided' });
    });
  });
});
