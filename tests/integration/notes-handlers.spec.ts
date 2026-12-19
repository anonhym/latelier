import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { IPC_CHANNELS } from '@shared/ipc';
import type { EffectiveNote, Note, NotesCopyResult, NotesChangedEvent, UnreviewedNotesList } from '@shared/types';
import { createRouter } from '../../electron/ipc/router';
import { registerNotesChannels } from '../../electron/ipc/handlers/notes';
import { registerFamiliesChannels } from '../../electron/ipc/handlers/families';
import { FamilyRepo } from '../../electron/db/repositories/FamilyRepo';
import { ReferenceRulesRepo } from '../../electron/db/repositories/ReferenceRulesRepo';
import { RowSummaryRepo } from '../../electron/db/repositories/RowSummaryRepo';
import { FamilyService } from '../../electron/services/FamilyService';
import { createTempDb, insertConnectionRow, type TempDb } from '../helpers/db';
import { createIpcShim } from '../helpers/ipcShim';
import { testSenderCheck } from '../helpers/ipcSender';
import { createNotes } from '../helpers/notes';

/**
 * Drives every `notes:*` channel through the real router and zod schemas over a
 * temp SQLite file, so a payload the renderer sends is proven to be one a
 * schema takes and a service refusal is proven to cross as its typed code.
 */
const A = 'notes-conn-a';
const B = 'notes-conn-b';

describe('notes channels via router', () => {
  let tmp: TempDb;
  let events: NotesChangedEvent[];
  // A channel can be registered once, so each test gets its own router and shim.
  let shim: ReturnType<typeof createIpcShim>;
  let familyId: string;

  async function call<T>(channel: string, payload?: unknown): Promise<T> {
    const env = await shim.invoke<T>(channel, payload);
    if (!env.ok) throw new Error(`${channel} failed: ${env.error.code} ${env.error.message}`);
    return env.data;
  }

  async function fail(channel: string, payload?: unknown) {
    const env = await shim.invoke(channel, payload);
    if (env.ok) throw new Error(`${channel} unexpectedly succeeded`);
    return env.error;
  }

  beforeEach(async () => {
    tmp = createTempDb();
    insertConnectionRow(tmp.db, A);
    insertConnectionRow(tmp.db, B);
    events = [];
    const { svc } = createNotes(tmp.db, (e) => events.push(e));
    shim = createIpcShim();
    const router = createRouter(shim.ipcMain, testSenderCheck);
    registerNotesChannels(router, svc);
    registerFamiliesChannels(
      router,
      new FamilyService(new FamilyRepo(tmp.db), new ReferenceRulesRepo(tmp.db), new RowSummaryRepo(tmp.db), svc),
    );
    familyId = (await call<{ id: string }>(IPC_CHANNELS.familiesCreate, { name: 'Shop', memberIds: [A, B] })).id;
    // Joining a Family tells each member; the tests below look at what they do themselves.
    events.length = 0;
  });
  afterEach(() => tmp.cleanup());

  const setNote = (owner: object, text: string, over: object = {}) =>
    call<Note>(IPC_CHANNELS.notesSet, { owner, dbName: 'shop', collection: 'orders', text, ...over });

  it('lists effective Notes with decrypted text, filtered by Database and Collection', async () => {
    await setNote({ familyId }, 'Shared orders.');
    await setNote({ connectionId: A }, 'Local sku.', { field: 'sku' });
    await setNote({ connectionId: A }, 'Users.', { collection: 'users' });

    const all = await call<EffectiveNote[]>(IPC_CHANNELS.notesList, { connectionId: A });
    expect(all.map((n) => [n.collection, n.field, n.text, n.origin])).toEqual([
      ['orders', '', 'Shared orders.', 'shared'],
      ['orders', 'sku', 'Local sku.', 'local'],
      ['users', '', 'Users.', 'local'],
    ]);
    const one = await call<EffectiveNote[]>(IPC_CHANNELS.notesList, { connectionId: A, dbName: 'shop', collection: 'orders' });
    expect(one.map((n) => n.text)).toEqual(['Shared orders.', 'Local sku.']);
    expect(await call<EffectiveNote[]>(IPC_CHANNELS.notesList, { connectionId: B, dbName: 'shop' })).toHaveLength(1);
  });

  it('refuses a collection without its database', async () => {
    const error = await fail(IPC_CHANNELS.notesList, { connectionId: A, collection: 'orders' });
    expect(error.code).toBe('VALIDATION');
    expect(events).toEqual([]);
  });

  it('sets a Note and pushes a hint to list again', async () => {
    const note = await setNote({ connectionId: A }, 'Hello.');
    expect(note).toMatchObject({ owner: { connectionId: A }, text: 'Hello.', reviewed: true, authorKind: 'user' });
    expect(events).toEqual([{ connectionId: A }]);
  });

  it('answers VALIDATION with the kinds found, and saves the same text with allowDetected', async () => {
    const text = 'Ask jane@example.com.';
    const refused = await fail(IPC_CHANNELS.notesSet, { owner: { connectionId: A }, dbName: 'shop', collection: 'orders', text });
    expect(refused.code).toBe('VALIDATION');
    expect(refused.details).toEqual({ kinds: ['email'] });
    expect(await call<EffectiveNote[]>(IPC_CHANNELS.notesList, { connectionId: A })).toEqual([]);

    const saved = await setNote({ connectionId: A }, text, { allowDetected: true });
    expect(saved.text).toBe(text);
  });

  it('answers VALIDATION for text outside 1 to 500 characters and for an unsafe name', async () => {
    expect((await fail(IPC_CHANNELS.notesSet, { owner: { connectionId: A }, dbName: 'shop', text: '   ' })).code).toBe('VALIDATION');
    expect((await fail(IPC_CHANNELS.notesSet, { owner: { connectionId: A }, dbName: 'shop', text: 'x'.repeat(501) })).code).toBe('VALIDATION');
    expect((await fail(IPC_CHANNELS.notesSet, { owner: { connectionId: A }, dbName: 'shop', field: 'sku', text: 'no collection' })).code).toBe('VALIDATION');
    expect((await fail(IPC_CHANNELS.notesSet, { owner: { connectionId: A }, dbName: 'sh\u0000op', text: 'x' })).code).toBe('VALIDATION');
  });

  it('refuses a payload with two owners, no owner or an empty database name, before the service runs', async () => {
    const both = await fail(IPC_CHANNELS.notesSet, { owner: { connectionId: A, familyId }, dbName: 'shop', text: 'x' });
    expect(both.code).toBe('VALIDATION');
    expect((await fail(IPC_CHANNELS.notesSet, { owner: {}, dbName: 'shop', text: 'x' })).code).toBe('VALIDATION');
    expect((await fail(IPC_CHANNELS.notesSet, { dbName: 'shop', text: 'x' })).code).toBe('VALIDATION');
    expect((await fail(IPC_CHANNELS.notesSet, { owner: { connectionId: A }, dbName: '', text: 'x' })).code).toBe('VALIDATION');
    expect(events).toEqual([]);
  });

  it('refuses authorship keys on notes:set: a Note the user saves cannot claim an Agent author', async () => {
    const error = await fail(IPC_CHANNELS.notesSet, {
      owner: { connectionId: A },
      dbName: 'shop',
      collection: 'orders',
      text: 'Sent with extra keys.',
      reviewed: false,
      authorKind: 'agent',
      authorTokenId: 'tok-1',
      authorName: 'Claude',
      saveNotesUnreviewed: true,
    });
    expect(error.code).toBe('VALIDATION');
    expect(await call<Note[]>(IPC_CHANNELS.notesList, { connectionId: A })).toEqual([]);
    expect(events).toEqual([]);
  });

  it('refuses an unknown key on notes:list and on the destructive notes:deleteUnreviewed', async () => {
    const { svc } = createNotes(tmp.db, () => undefined);
    svc.write({ connectionId: A }, { dbName: 'shop', collection: 'orders', field: '' }, 'Agent text.', {
      reviewed: false, authorKind: 'agent', authorTokenId: 'tok-1', authorName: 'Claude',
    });
    expect((await fail(IPC_CHANNELS.notesList, { connectionId: A, extra: true })).code).toBe('VALIDATION');
    expect((await fail(IPC_CHANNELS.notesListUnreviewed, { tokenId: 'tok-1', extra: true })).code).toBe('VALIDATION');
    expect((await fail(IPC_CHANNELS.notesDeleteUnreviewed, { tokenId: 'tok-1', count: 1, extra: true })).code).toBe('VALIDATION');
    expect((await call<UnreviewedNotesList>(IPC_CHANNELS.notesListUnreviewed, { tokenId: 'tok-1' })).notes).toHaveLength(1);
  });

  it('answers NOT_FOUND for an owner that does not exist', async () => {
    expect((await fail(IPC_CHANNELS.notesSet, { owner: { connectionId: 'nope' }, dbName: 'shop', text: 'x' })).code).toBe('NOT_FOUND');
    expect((await fail(IPC_CHANNELS.notesSet, { owner: { familyId: 'nope' }, dbName: 'shop', text: 'x' })).code).toBe('NOT_FOUND');
  });

  it('overrides, hides and resets through the channels', async () => {
    const shared = await setNote({ familyId }, 'Shared.');
    const override = await call<Note>(IPC_CHANNELS.notesOverride, { connectionId: A, sharedNoteId: shared.id, patch: { text: 'Mine.' } });
    expect(override.text).toBe('Mine.');
    expect((await call<EffectiveNote[]>(IPC_CHANNELS.notesList, { connectionId: A }))[0]).toMatchObject({ origin: 'override', sharedNoteId: shared.id });

    const hidden = await call<Note>(IPC_CHANNELS.notesOverride, { connectionId: A, sharedNoteId: shared.id, patch: { hidden: true } });
    expect(hidden).toMatchObject({ id: override.id, hidden: true, text: '' });
    const listed = await call<EffectiveNote[]>(IPC_CHANNELS.notesList, { connectionId: A });
    expect(listed).toHaveLength(1);
    expect(listed[0].hidden).toBe(true);

    expect(await call(IPC_CHANNELS.notesResetToShared, { id: hidden.id })).toBeUndefined();
    expect((await call<EffectiveNote[]>(IPC_CHANNELS.notesList, { connectionId: A }))[0]).toMatchObject({ id: shared.id, origin: 'shared' });
  });

  it('answers VALIDATION for an override patch that is not text or hidden:true, and carries kinds for a value', async () => {
    const shared = await setNote({ familyId }, 'Shared.');
    const base = { connectionId: A, sharedNoteId: shared.id };
    expect((await fail(IPC_CHANNELS.notesOverride, { ...base, patch: { hidden: false } })).code).toBe('VALIDATION');
    expect((await fail(IPC_CHANNELS.notesOverride, { ...base, patch: {} })).code).toBe('VALIDATION');
    expect((await fail(IPC_CHANNELS.notesOverride, { ...base, patch: { text: 'x', hidden: true } })).code).toBe('VALIDATION');
    const scanned = await fail(IPC_CHANNELS.notesOverride, { ...base, patch: { text: 'call 123456789' } });
    expect(scanned.code).toBe('VALIDATION');
    expect(scanned.details).toEqual({ kinds: ['digits'] });
    const allowed = await call<Note>(IPC_CHANNELS.notesOverride, { ...base, patch: { text: 'call 123456789', allowDetected: true } });
    expect(allowed.text).toBe('call 123456789');
  });

  it('deletes a Note and answers NOT_FOUND for an unknown id', async () => {
    const note = await setNote({ connectionId: A }, 'Bye.');
    expect(await call(IPC_CHANNELS.notesDelete, { id: note.id })).toBeUndefined();
    expect(await call<EffectiveNote[]>(IPC_CHANNELS.notesList, { connectionId: A })).toEqual([]);
    expect((await fail(IPC_CHANNELS.notesDelete, { id: note.id })).code).toBe('NOT_FOUND');
    expect((await fail(IPC_CHANNELS.notesDelete, {})).code).toBe('VALIDATION');
  });

  it('lists, reviews and deletes Unreviewed Notes', async () => {
    const { svc } = createNotes(tmp.db);
    const write = (connectionId: string, token: string, collection: string) =>
      svc.write({ connectionId }, { dbName: 'shop', collection, field: '' }, `Text ${collection}.`, {
        reviewed: false, authorKind: 'agent', authorTokenId: token, authorName: 'Claude',
      });
    const first = write(A, 'tok-1', 'orders');
    write(B, 'tok-1', 'users');
    write(A, 'tok-2', 'items');

    expect((await call<UnreviewedNotesList>(IPC_CHANNELS.notesListUnreviewed, {})).notes.map((n) => n.text).sort((a, b) => a.localeCompare(b))).toEqual([
      'Text items.',
      'Text orders.',
      'Text users.',
    ]);
    expect((await call<UnreviewedNotesList>(IPC_CHANNELS.notesListUnreviewed, { tokenId: 'tok-1' })).notes).toHaveLength(2);

    const kept = await call<Note>(IPC_CHANNELS.notesReview, { id: first.id, updatedAt: first.updatedAt });
    expect(kept).toMatchObject({ reviewed: true, authorTokenId: 'tok-1' });
    expect((await call<UnreviewedNotesList>(IPC_CHANNELS.notesListUnreviewed, { tokenId: 'tok-1' })).notes).toHaveLength(1);

    // The count is the number the user saw: a different one deletes nothing.
    expect((await fail(IPC_CHANNELS.notesDeleteUnreviewed, { tokenId: 'tok-1', count: 2 })).code).toBe('CONFLICT');
    expect((await call<UnreviewedNotesList>(IPC_CHANNELS.notesListUnreviewed, { tokenId: 'tok-1' })).notes).toHaveLength(1);
    expect(await call(IPC_CHANNELS.notesDeleteUnreviewed, { tokenId: 'tok-1', count: 1 })).toEqual({ deleted: 1 });
    expect((await call<UnreviewedNotesList>(IPC_CHANNELS.notesListUnreviewed, {})).notes.map((n) => n.authorTokenId)).toEqual(['tok-2']);
    expect((await fail(IPC_CHANNELS.notesDeleteUnreviewed, {})).code).toBe('VALIDATION');
    expect((await fail(IPC_CHANNELS.notesDeleteUnreviewed, { tokenId: 'tok-1' })).code).toBe('VALIDATION');
    expect((await fail(IPC_CHANNELS.notesReview, { id: 'nope', updatedAt: first.updatedAt })).code).toBe('NOT_FOUND');
    expect((await fail(IPC_CHANNELS.notesReview, { id: first.id })).code).toBe('VALIDATION');
    expect((await fail(IPC_CHANNELS.notesReview, { id: first.id, updatedAt: first.updatedAt, extra: 1 })).code).toBe('VALIDATION');
    // A Keep that names a version the Note no longer has is refused.
    const second = write(A, 'tok-3', 'stale');
    expect((await fail(IPC_CHANNELS.notesReview, { id: second.id, updatedAt: '2020-01-01T00:00:00.000Z' })).code).toBe('CONFLICT');
  });

  it('lists, per Agent, the Unreviewed Notes that cannot be opened', async () => {
    const { svc } = createNotes(tmp.db);
    const write = (collection: string) =>
      svc.write({ connectionId: A }, { dbName: 'shop', collection, field: '' }, `Text ${collection}.`, {
        reviewed: false, authorKind: 'agent', authorTokenId: 'tok-1', authorName: 'Claude',
      });
    write('orders');
    const broken = write('users');
    const donor = svc.write({ connectionId: A }, { dbName: 'shop', collection: 'donors', field: '' }, 'Donor.', {
      reviewed: true, authorKind: 'user', authorTokenId: null, authorName: null,
    });
    const body = (tmp.db.prepare('SELECT body FROM notes WHERE id = ?').get(donor.id) as { body: Buffer }).body;
    tmp.db.prepare('UPDATE notes SET body = ? WHERE id = ?').run(body, broken.id);
    const out = await call<UnreviewedNotesList>(IPC_CHANNELS.notesListUnreviewed, {});
    expect(out.notes.map((n) => n.text)).toEqual(['Text orders.']);
    expect(out.unreadable).toEqual([{ tokenId: 'tok-1', count: 1 }]);
  });

  it('copies a collection\'s Notes to a new name and reports what it skipped', async () => {
    await setNote({ connectionId: A }, 'Old.');
    await setNote({ connectionId: A }, 'Old sku.', { field: 'sku' });
    await setNote({ connectionId: A }, 'Taken.', { collection: 'orders_v2', field: 'sku' });
    const result = await call<NotesCopyResult>(IPC_CHANNELS.notesCopyToCollection, {
      connectionId: A,
      dbName: 'shop',
      from: 'orders',
      to: 'orders_v2',
    });
    expect(result).toEqual({ copied: 1, skipped: 1 });
    expect((await call<EffectiveNote[]>(IPC_CHANNELS.notesList, { connectionId: A, dbName: 'shop', collection: 'orders_v2' })).map((n) => n.text)).toEqual(['Old.', 'Taken.']);
    expect((await fail(IPC_CHANNELS.notesCopyToCollection, { connectionId: A, dbName: 'shop', from: 'orders' })).code).toBe('VALIDATION');
    expect((await fail(IPC_CHANNELS.notesCopyToCollection, { connectionId: 'nope', dbName: 'shop', from: 'a', to: 'b' })).code).toBe('NOT_FOUND');
  });

  it('shares and keeps Notes through Family membership channels', async () => {
    await setNote({ familyId }, 'Shared.');
    await call(IPC_CHANNELS.familiesSetMembership, { connectionIds: [A], familyId: null, keepAsLocal: true });
    expect((await call<EffectiveNote[]>(IPC_CHANNELS.notesList, { connectionId: A })).map((n) => [n.text, n.origin])).toEqual([['Shared.', 'local']]);
  });
});
