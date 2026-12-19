import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { EffectiveNote, NotesChangedEvent, SettingOwner } from '@shared/types';
import { FamilyRepo } from '../../electron/db/repositories/FamilyRepo';
import { NotesRepo } from '../../electron/db/repositories/NotesRepo';
import { ReferenceRulesRepo } from '../../electron/db/repositories/ReferenceRulesRepo';
import { RowSummaryRepo } from '../../electron/db/repositories/RowSummaryRepo';
import { ConflictError, NotFoundError, ValidationError } from '../../electron/errors';
import { visibleNotes } from '../../electron/services/effectiveNotes';
import { FamilyService } from '../../electron/services/FamilyService';
import { NotesService } from '../../electron/services/NotesService';
import { cellType, createTempCipher, createTempDb, insertConnectionRow, type TempDb } from '../helpers/db';

const A = 'conn-a';
const B = 'conn-b';
const C = 'conn-c';

describe('NotesService over real SQLite', () => {
  let tmp: TempDb;
  let repo: NotesRepo;
  let svc: NotesService;
  let families: FamilyService;
  let events: NotesChangedEvent[];
  /** Whether each event fired while a SQLite transaction was still open. */
  let emittedInTransaction: boolean[];
  let clock: number;
  const warn = vi.fn();

  beforeEach(() => {
    tmp = createTempDb();
    for (const id of [A, B, C]) insertConnectionRow(tmp.db, id);
    events = [];
    emittedInTransaction = [];
    clock = Date.parse('2026-12-17T10:00:00.000Z');
    warn.mockClear();
    repo = new NotesRepo(tmp.db, createTempCipher(), { warn });
    svc = new NotesService({
      repo,
      emit: (e) => {
        events.push(e);
        emittedInTransaction.push(tmp.db.inTransaction);
      },
      now: () => new Date((clock += 1000)),
    });
    families = new FamilyService(
      new FamilyRepo(tmp.db),
      new ReferenceRulesRepo(tmp.db),
      new RowSummaryRepo(tmp.db),
      svc,
    );
  });
  afterEach(() => tmp.cleanup());

  const conn = (connectionId: string): SettingOwner => ({ connectionId });
  const fam = (familyId: string): SettingOwner => ({ familyId });
  const set = (owner: SettingOwner, text: string, over: { collection?: string; field?: string; dbName?: string } = {}) =>
    svc.set({ owner, dbName: over.dbName ?? 'shop', collection: over.collection ?? 'orders', field: over.field ?? '', text });

  /** What a Connection can observe, so it compares across a leave or a delete: ids, origins and owners all change. */
  const observed = (connectionId: string) =>
    visibleNotes(svc.effective(connectionId)).map((n) => ({
      db: n.dbName,
      collection: n.collection,
      field: n.field,
      text: n.text,
      reviewed: n.reviewed,
      authorKind: n.authorKind,
      authorTokenId: n.authorTokenId,
      authorName: n.authorName,
    }));

  const hiddenCount = (connectionId: string) =>
    (tmp.db.prepare('SELECT COUNT(*) AS n FROM notes WHERE hidden = 1 AND connection_id = ?').get(connectionId) as { n: number }).n;

  const raw = (id: string) =>
    tmp.db.prepare('SELECT * FROM notes WHERE id = ?').get(id) as Record<string, unknown>;

  describe('set', () => {
    it('writes a Note on a Database, a Collection and a field, one per target', () => {
      const db = svc.set({ owner: conn(A), dbName: 'shop', text: 'The shop database.' });
      const coll = set(conn(A), 'Orders placed by customers.');
      const field = set(conn(A), 'Total in cents.', { field: 'total' });
      expect([db, coll, field].map((n) => [n.collection, n.field, n.text])).toEqual([
        ['', '', 'The shop database.'],
        ['orders', '', 'Orders placed by customers.'],
        ['orders', 'total', 'Total in cents.'],
      ]);
      expect(db).toMatchObject({ owner: conn(A), hidden: false, reviewed: true, authorKind: 'user', authorTokenId: null, authorName: null });
      expect(events).toEqual([{ connectionId: A }, { connectionId: A }, { connectionId: A }]);
    });

    it('replaces the Note for a target instead of adding a second one', () => {
      const first = set(conn(A), 'First text.');
      const second = set(conn(A), 'Second text.');
      expect(second.id).toBe(first.id);
      expect(second.text).toBe('Second text.');
      expect(second.createdAt).toBe(first.createdAt);
      expect(Date.parse(second.updatedAt)).toBeGreaterThan(Date.parse(first.updatedAt));
      expect(svc.effective(A)).toHaveLength(1);
    });

    it('trims the text it stores', () => {
      expect(set(conn(A), '  padded \n').text).toBe('padded');
    });

    it('gives a user over an Agent row the user as author and reviewed, with no token left', () => {
      const first = svc.write(conn(A), { dbName: 'shop', collection: 'orders', field: '' }, 'Agent wrote this.', {
        reviewed: false, authorKind: 'agent', authorTokenId: 'tok-1', authorName: 'Claude',
      });
      expect(first).toMatchObject({ reviewed: false, authorKind: 'agent', authorTokenId: 'tok-1', authorName: 'Claude' });
      const edited = set(conn(A), 'The user edited it.');
      expect(edited.id).toBe(first.id);
      expect(edited).toMatchObject({ reviewed: true, authorKind: 'user', authorTokenId: null, authorName: null });
    });

    it('refuses a text outside 1 to 500 characters, an unsafe one, and a bad target, as VALIDATION', () => {
      expect(() => set(conn(A), '   ')).toThrow(ValidationError);
      expect(() => set(conn(A), 'x'.repeat(501))).toThrow(ValidationError);
      expect(() => set(conn(A), 'bad\u202Etext')).toThrow(ValidationError);
      expect(() => svc.set({ owner: conn(A), dbName: 'shop', field: 'sku', text: 'no collection' })).toThrow(ValidationError);
      expect(() => set(conn(A), 'ok', { field: 'a..b' })).toThrow(ValidationError);
      expect(svc.effective(A)).toEqual([]);
    });

    it('refuses a text holding a value with the kinds found, and saves it after Save anyway', () => {
      const text = 'Ask jane@example.com about 123456789 and a1b2c3d4e5f6a7b8c9d0e1f2.';
      let caught: unknown;
      try {
        set(conn(A), text);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(ValidationError);
      expect((caught as ValidationError).details).toEqual({ kinds: ['email', 'objectId', 'digits'] });
      expect((caught as ValidationError).message).toBe(
        'This looks like it contains an email address and an ObjectId and a long number. Notes describe data and should not contain it.',
      );
      expect(svc.effective(A)).toEqual([]);
      expect(events).toEqual([]);

      const saved = svc.set({ owner: conn(A), dbName: 'shop', collection: 'orders', text, allowDetected: true });
      expect(saved.text).toBe(text);
    });

    it('refuses an owner that does not exist as NOT_FOUND', () => {
      expect(() => set(conn('nope'), 'text')).toThrow(NotFoundError);
      expect(() => set(fam('nope'), 'text')).toThrow(NotFoundError);
    });
  });

  describe('storage', () => {
    it('stores the text sealed: a blob with no plaintext in it', () => {
      const note = set(conn(A), 'Totally secret customer wording.');
      expect(cellType(tmp.db, 'notes', 'body', note.id)).toBe('blob');
      const body = raw(note.id).body as Buffer;
      expect(Buffer.isBuffer(body)).toBe(true);
      expect(body.includes(Buffer.from('secret'))).toBe(false);
      expect(body.toString('utf8')).not.toContain('Totally');
    });

    it('seals each row against its own id, so a blob moved to another row does not open', () => {
      const one = set(conn(A), 'One.');
      const two = set(conn(A), 'Two.', { collection: 'users' });
      tmp.db.prepare('UPDATE notes SET body = ? WHERE id = ?').run(raw(one.id).body, two.id);
      expect(() => repo.findByIdOrThrow(two.id)).toThrow(/could not be decrypted/);
      // A listing skips the unreadable row, names it and keeps the others.
      expect(svc.effective(A).map((n) => n.id)).toEqual([one.id]);
      expect(warn).toHaveBeenCalledWith('db', 'skipped an unreadable encrypted cell', {
        table: 'notes',
        column: 'body',
        id: two.id,
      });
    });

    it('refuses a plaintext cell in the body column rather than reading it', () => {
      const note = set(conn(A), 'Sealed.');
      tmp.db.prepare('UPDATE notes SET body = ? WHERE id = ?').run('plain text', note.id);
      expect(() => repo.findByIdOrThrow(note.id)).toThrow(/could not be decrypted/);
    });

    it('raises CONFLICT for a second row for the same owner and target at the repository', () => {
      const note = set(conn(A), 'First.');
      expect(() =>
        repo.insert({
          id: 'dup',
          owner: conn(A),
          dbName: note.dbName,
          collection: note.collection,
          field: note.field,
          content: { text: 'Second.' },
          author: { reviewed: true, authorKind: 'user', authorTokenId: null, authorName: null },
          createdAt: 'x',
          updatedAt: 'x',
        }),
      ).toThrow(ConflictError);
    });
  });

  describe('Families, Overrides and hiding', () => {
    let familyId: string;
    beforeEach(() => {
      familyId = families.create({ name: 'Shop', memberIds: [A, B] }).id;
    });

    it('shows a shared Note on every member, as shared', () => {
      events.length = 0;
      set(fam(familyId), 'Shared wording.');
      for (const id of [A, B]) {
        expect(svc.effective(id).map((n) => [n.text, n.origin])).toEqual([['Shared wording.', 'shared']]);
      }
      expect(svc.effective(C)).toEqual([]);
      expect(events).toEqual([{ familyId }]);
    });

    it('replaces a shared Note on one Connection only, naming the Note it replaces, and Reset restores it', () => {
      const shared = set(fam(familyId), 'Shared wording.');
      const override = svc.override({ connectionId: A, sharedNoteId: shared.id, patch: { text: 'Only on A.' } });
      expect(override.owner).toEqual(conn(A));
      const onA = svc.effective(A);
      expect(onA).toHaveLength(1);
      expect(onA[0]).toMatchObject({ id: override.id, text: 'Only on A.', origin: 'override', sharedNoteId: shared.id });
      expect(svc.effective(B)[0]).toMatchObject({ text: 'Shared wording.', origin: 'shared' });

      // Asking again updates the same row.
      const again = svc.override({ connectionId: A, sharedNoteId: shared.id, patch: { text: 'Changed on A.' } });
      expect(again.id).toBe(override.id);

      svc.resetToShared(override.id);
      expect(svc.effective(A)[0]).toMatchObject({ id: shared.id, text: 'Shared wording.', origin: 'shared' });
    });

    it('hides a shared Note on one Connection only, keeps the hidden row listed, and Reset restores it', () => {
      const shared = set(fam(familyId), 'Shared wording.');
      const hidden = svc.override({ connectionId: A, sharedNoteId: shared.id, patch: { hidden: true } });
      expect(hidden).toMatchObject({ hidden: true, text: '' });
      expect(raw(hidden.id).body).toBeNull();

      const onA = svc.effective(A);
      expect(onA.map((n) => [n.id, n.hidden, n.origin])).toEqual([[hidden.id, true, 'override']]);
      expect(visibleNotes(onA)).toEqual([]);
      expect(visibleNotes(svc.effective(B)).map((n) => n.text)).toEqual(['Shared wording.']);

      // The hide can be replaced by text, and back.
      const shown = svc.override({ connectionId: A, sharedNoteId: shared.id, patch: { text: 'Back with text.' } });
      expect(shown).toMatchObject({ id: hidden.id, hidden: false, text: 'Back with text.' });
      expect(raw(shown.id).body).not.toBeNull();
      svc.override({ connectionId: A, sharedNoteId: shared.id, patch: { hidden: true } });
      svc.resetToShared(hidden.id);
      expect(visibleNotes(svc.effective(A)).map((n) => n.text)).toEqual(['Shared wording.']);
    });

    it('scans an Override text like a Note, and saves it after Save anyway', () => {
      const shared = set(fam(familyId), 'Shared wording.');
      expect(() =>
        svc.override({ connectionId: A, sharedNoteId: shared.id, patch: { text: 'mail a@b.co' } }),
      ).toThrow(ValidationError);
      const saved = svc.override({ connectionId: A, sharedNoteId: shared.id, patch: { text: 'mail a@b.co', allowDetected: true } });
      expect(saved.text).toBe('mail a@b.co');
    });

    it('refuses to override a Note that is not shared with the Connection, or not shared at all', () => {
      const shared = set(fam(familyId), 'Shared wording.');
      const local = set(conn(A), 'Local.', { collection: 'users' });
      expect(() => svc.override({ connectionId: C, sharedNoteId: shared.id, patch: { hidden: true } })).toThrow(ValidationError);
      expect(() => svc.override({ connectionId: A, sharedNoteId: local.id, patch: { hidden: true } })).toThrow(ValidationError);
      expect(() => svc.override({ connectionId: 'nope', sharedNoteId: shared.id, patch: { hidden: true } })).toThrow(NotFoundError);
      expect(() => svc.override({ connectionId: A, sharedNoteId: 'nope', patch: { hidden: true } })).toThrow(NotFoundError);
    });

    it('refuses Reset on a Note that overrides nothing, a Family Note, and an unknown id', () => {
      const shared = set(fam(familyId), 'Shared wording.');
      const local = set(conn(A), 'Local.', { collection: 'users' });
      expect(() => svc.resetToShared(local.id)).toThrow(ValidationError);
      expect(() => svc.resetToShared(shared.id)).toThrow(ValidationError);
      expect(() => svc.resetToShared('nope')).toThrow(NotFoundError);
      const loose = set(conn(C), 'Not in a family.');
      expect(() => svc.resetToShared(loose.id)).toThrow(ValidationError);
    });

    it('cannot write a hidden row for a Family', () => {
      expect(() =>
        svc.write(fam(familyId), { dbName: 'shop', collection: 'orders', field: '' }, { hidden: true }, {
          reviewed: true, authorKind: 'user', authorTokenId: null, authorName: null,
        }),
      ).toThrow(ValidationError);
    });
  });

  describe('joining, leaving and deleting a Family', () => {
    it('turns a local Note with a shared counterpart into an Override on join', () => {
      const familyId = families.create({ name: 'Shop', memberIds: [A] }).id;
      set(fam(familyId), 'Shared wording.');
      set(conn(B), 'B wording.');
      families.setMembership({ connectionIds: [B], familyId });
      expect(svc.effective(B).map((n) => [n.text, n.origin])).toEqual([['B wording.', 'override']]);
      expect(svc.effective(A).map((n) => [n.text, n.origin])).toEqual([['Shared wording.', 'shared']]);
    });

    function seedShared(): string {
      const familyId = families.create({ name: 'Shop', memberIds: [A, B] }).id;
      set(fam(familyId), 'Shared on orders.');
      set(fam(familyId), 'Shared field.', { field: 'total' });
      set(fam(familyId), 'Shared database.', { collection: '' });
      set(fam(familyId), 'Shared users.', { collection: 'users' });
      set(conn(A), 'A wording.', { collection: 'users' });
      const toHide = svc.effective(A).find((n) => n.field === 'total');
      svc.override({ connectionId: A, sharedNoteId: toHide?.id ?? 'missing', patch: { hidden: true } });
      return familyId;
    }

    it('leaving with keep leaves the Connection reading the same Notes; the Family and its other members are unchanged', () => {
      seedShared();
      const beforeA = observed(A);
      const beforeB = observed(B);
      expect(beforeA.map((n) => n.text)).toEqual(['Shared database.', 'Shared on orders.', 'A wording.']);

      families.setMembership({ connectionIds: [A], familyId: null, keepAsLocal: true });

      expect(observed(A)).toEqual(beforeA);
      // The hidden Override went with the membership: the Connection has no row there, as it read before.
      expect(svc.effective(A).every((n) => n.origin === 'local')).toBe(true);
      expect(hiddenCount(A)).toBe(0);
      expect(observed(B)).toEqual(beforeB);
      expect(svc.effective(B).every((n) => n.origin === 'shared')).toBe(true);
    });

    it('leaving without keep leaves only the Connection\'s own Notes', () => {
      seedShared();
      families.setMembership({ connectionIds: [A], familyId: null });
      expect(observed(A).map((n) => n.text)).toEqual(['A wording.']);
      expect(svc.effective(B)).toHaveLength(4);
    });

    it('deleting with keep leaves every member reading the same Notes', () => {
      const familyId = seedShared();
      const beforeA = observed(A);
      const beforeB = observed(B);
      families.delete({ id: familyId, keepAsLocal: true });
      expect(observed(A)).toEqual(beforeA);
      expect(observed(B)).toEqual(beforeB);
      expect(svc.effective(B).every((n) => n.origin === 'local')).toBe(true);
      expect(tmp.db.prepare('SELECT COUNT(*) AS n FROM notes WHERE family_id IS NOT NULL').get()).toEqual({ n: 0 });
    });

    it('deleting without keep drops the shared Notes and keeps each member\'s own', () => {
      const familyId = seedShared();
      families.delete({ id: familyId, keepAsLocal: false });
      expect(observed(A).map((n) => n.text)).toEqual(['A wording.']);
      expect(observed(B)).toEqual([]);
    });

    it('re-seals each copy under its own id and keeps the reviewed mark and the Agent as author', () => {
      const familyId = families.create({ name: 'Shop', memberIds: [A] }).id;
      const agent = svc.write(fam(familyId), { dbName: 'shop', collection: 'orders', field: '' }, 'Unreviewed shared.', {
        reviewed: false, authorKind: 'agent', authorTokenId: 'tok-1', authorName: 'Claude',
      });
      events.length = 0;
      families.setMembership({ connectionIds: [A], familyId: null, keepAsLocal: true });
      const copy = svc.effective(A)[0];
      expect(copy.id).not.toBe(agent.id);
      expect(copy).toMatchObject({
        owner: conn(A),
        origin: 'local',
        text: 'Unreviewed shared.',
        reviewed: false,
        authorKind: 'agent',
        authorTokenId: 'tok-1',
        authorName: 'Claude',
      });
      expect((raw(copy.id).body as Buffer).equals(raw(agent.id).body as Buffer)).toBe(false);
      expect(events).toContainEqual({ connectionId: A });
    });

    it('does not copy a Note the Connection already holds a row for, hidden or not', () => {
      const familyId = families.create({ name: 'Shop', memberIds: [A] }).id;
      const shared = set(fam(familyId), 'Shared.');
      set(fam(familyId), 'Shared users.', { collection: 'users' });
      svc.override({ connectionId: A, sharedNoteId: shared.id, patch: { hidden: true } });
      expect(svc.copyFamilyToConnection(familyId, A)).toBe(1);
      expect(visibleNotes(svc.effective(A)).map((n) => n.text)).toEqual(['Shared users.']);
    });
  });

  describe('a hidden Override does not outlive the shared Note it hides', () => {
    let familyId: string;
    let shared: { id: string };
    beforeEach(() => {
      familyId = families.create({ name: 'Shop', memberIds: [A, B] }).id;
      shared = set(fam(familyId), 'Shared wording.');
      svc.override({ connectionId: A, sharedNoteId: shared.id, patch: { hidden: true } });
      events.length = 0;
    });

    const textsOn = (connectionId: string) => visibleNotes(svc.effective(connectionId)).map((n) => n.text);

    it('is deleted with the shared Note, so a Note written there later shows on that Connection', () => {
      expect(hiddenCount(A)).toBe(1);
      svc.delete(shared.id);
      expect(hiddenCount(A)).toBe(0);
      expect(svc.effective(A)).toEqual([]);
      expect(events).toContainEqual({ familyId });
      expect(events).toContainEqual({ connectionId: A });

      set(fam(familyId), 'Written later.');
      expect(textsOn(A)).toEqual(['Written later.']);
      expect(textsOn(B)).toEqual(['Written later.']);
    });

    it('leaves a text Override alone, which becomes a local Note when the shared one goes', () => {
      svc.override({ connectionId: B, sharedNoteId: shared.id, patch: { text: 'B wording.' } });
      svc.delete(shared.id);
      expect(svc.effective(B).map((n) => [n.text, n.origin])).toEqual([['B wording.', 'local']]);
    });

    it('does not touch a hidden Override on the same target in another Family or outside one', () => {
      const other = families.create({ name: 'Other', memberIds: [C] }).id;
      const otherShared = set(fam(other), 'Other wording.');
      svc.override({ connectionId: C, sharedNoteId: otherShared.id, patch: { hidden: true } });
      svc.delete(shared.id);
      expect(hiddenCount(C)).toBe(1);
    });

    it('is deleted with an Unreviewed shared Note that an Agent\'s Unreviewed Notes are deleted with', () => {
      const agentShared = svc.write(fam(familyId), { dbName: 'shop', collection: 'users', field: '' }, 'Agent wording.', {
        reviewed: false, authorKind: 'agent', authorTokenId: 'tok-1', authorName: 'Claude',
      });
      svc.override({ connectionId: B, sharedNoteId: agentShared.id, patch: { hidden: true } });
      expect(hiddenCount(B)).toBe(1);
      svc.deleteUnreviewed('tok-1', 1);
      expect(hiddenCount(B)).toBe(0);
      // The first hidden Override sits under a Note nobody deleted.
      expect(hiddenCount(A)).toBe(1);
    });

    it('is deleted when its Connection leaves the Family without keep, and does not hide a Note after it rejoins', () => {
      families.setMembership({ connectionIds: [A], familyId: null });
      expect(hiddenCount(A)).toBe(0);
      expect(events).toContainEqual({ connectionId: A });
      families.setMembership({ connectionIds: [A], familyId });
      expect(textsOn(A)).toEqual(['Shared wording.']);
    });

    it('is deleted when its Connection leaves with keep, which then holds no Note there rather than a copy that is hidden', () => {
      families.setMembership({ connectionIds: [A], familyId: null, keepAsLocal: true });
      expect(hiddenCount(A)).toBe(0);
      expect(svc.effective(A)).toEqual([]);
      expect(textsOn(B)).toEqual(['Shared wording.']);
    });

    it('is deleted when its Connection moves to another Family, which shows its Note on that target', () => {
      const other = families.create({ name: 'Other', memberIds: [C] }).id;
      set(fam(other), 'Other wording.');
      families.setMembership({ connectionIds: [A], familyId: other });
      expect(hiddenCount(A)).toBe(0);
      expect(textsOn(A)).toEqual(['Other wording.']);
    });

    it.each([true, false])('is deleted with its Family (keep %s), and a Family made later does not inherit the hide', (keep) => {
      families.delete({ id: familyId, keepAsLocal: keep });
      expect(hiddenCount(A)).toBe(0);
      expect(textsOn(A)).toEqual([]);
      expect(textsOn(B)).toEqual(keep ? ['Shared wording.'] : []);
      const again = families.create({ name: 'Again', memberIds: [A] }).id;
      set(fam(again), 'Again wording.');
      expect(textsOn(A)).toEqual(['Again wording.']);
    });
  });

  describe('a Note whose text cannot be opened', () => {
    /** Moves another row's blob into this one, which no longer opens under its own id. */
    function corrupt(id: string, donor: string): void {
      tmp.db.prepare('UPDATE notes SET body = ? WHERE id = ?').run(raw(donor).body, id);
    }
    const unreadable = (owner: SettingOwner, over: { collection?: string; field?: string } = {}) => {
      const broken = set(owner, 'Will not open.', over);
      const donor = set(owner, 'Donor.', { collection: 'donors' });
      corrupt(broken.id, donor.id);
      svc.delete(donor.id);
      warn.mockClear();
      events.length = 0;
      return broken;
    };

    it('is deleted by id without being opened, and its owner is told', () => {
      const broken = unreadable(conn(A));
      expect(() => repo.findByIdOrThrow(broken.id)).toThrow(/could not be decrypted/);
      svc.delete(broken.id);
      expect(raw(broken.id)).toBeUndefined();
      expect(events).toEqual([{ connectionId: A }]);
    });

    it('is replaced by the user saving a Note on its target', () => {
      const broken = unreadable(conn(A));
      const saved = set(conn(A), 'Readable again.');
      expect(saved.id).toBe(broken.id);
      expect(svc.effective(A).map((n) => n.text)).toEqual(['Readable again.']);
    });

    it('is replaced by an Override of the shared Note it stands on, and can then be reset by id', () => {
      const familyId = families.create({ name: 'Shop', memberIds: [A] }).id;
      const shared = set(fam(familyId), 'Shared wording.');
      const broken = unreadable(conn(A));
      const mine = svc.override({ connectionId: A, sharedNoteId: shared.id, patch: { text: 'Mine.' } });
      expect(mine).toMatchObject({ id: broken.id, text: 'Mine.', owner: conn(A) });
      expect(svc.effective(A).map((n) => [n.text, n.origin])).toEqual([['Mine.', 'override']]);
      svc.resetToShared(broken.id);
      expect(raw(broken.id)).toBeUndefined();
      expect(visibleNotes(svc.effective(A)).map((n) => n.text)).toEqual(['Shared wording.']);
    });

    it('refuses an Override of a shared Note that cannot be opened, in words, and writes nothing', () => {
      const familyId = families.create({ name: 'Shop', memberIds: [A] }).id;
      const broken = unreadable(fam(familyId));
      let refusal: unknown;
      try {
        svc.override({ connectionId: A, sharedNoteId: broken.id, patch: { text: 'Mine.' } });
      } catch (err) {
        refusal = err;
      }
      expect(refusal).toBeInstanceOf(ValidationError);
      expect((refusal as Error).message).toMatch(/cannot be read, so it cannot be overridden/);
      expect((refusal as Error).message).not.toMatch(/decrypt/);
      expect(() => svc.override({ connectionId: A, sharedNoteId: broken.id, patch: { hidden: true } })).toThrow(ValidationError);
      expect(tmp.db.prepare('SELECT COUNT(*) AS n FROM notes WHERE connection_id = ?').get(A)).toEqual({ n: 0 });
      expect(events).toEqual([]);
    });

    it('can be reset by id while it is still unreadable', () => {
      const familyId = families.create({ name: 'Shop', memberIds: [A] }).id;
      set(fam(familyId), 'Shared wording.');
      const broken = unreadable(conn(A));
      expect(() => repo.findByIdOrThrow(broken.id)).toThrow(/could not be decrypted/);
      svc.resetToShared(broken.id);
      expect(raw(broken.id)).toBeUndefined();
      expect(visibleNotes(svc.effective(A)).map((n) => n.text)).toEqual(['Shared wording.']);
    });

    it('stays a Connection\'s own row when its Family is deleted with keep, and is not an error', () => {
      const familyId = families.create({ name: 'Shop', memberIds: [A] }).id;
      set(fam(familyId), 'Shared wording.');
      const broken = unreadable(conn(A));
      expect(() => families.delete({ id: familyId, keepAsLocal: true })).not.toThrow();
      // The unreadable row wins as an Override would: the shared copy does not replace it.
      expect(raw(broken.id)).toBeDefined();
      expect(svc.effective(A)).toEqual([]);
    });

    it('is skipped and named in the log when it is a shared Note a Connection keeps', () => {
      const familyId = families.create({ name: 'Shop', memberIds: [A] }).id;
      const broken = unreadable(fam(familyId));
      set(fam(familyId), 'Readable.', { collection: 'users' });
      expect(() => families.setMembership({ connectionIds: [A], familyId: null, keepAsLocal: true })).not.toThrow();
      expect(svc.effective(A).map((n) => n.text)).toEqual(['Readable.']);
      expect(warn).toHaveBeenCalledWith('db', 'skipped an unreadable encrypted cell', {
        table: 'notes',
        column: 'body',
        id: broken.id,
      });
    });

    it('is deleted with the other Unreviewed Notes of its Agent, hidden Overrides under it included', () => {
      const familyId = families.create({ name: 'Shop', memberIds: [A] }).id;
      const agent = svc.write(fam(familyId), { dbName: 'shop', collection: 'orders', field: '' }, 'Agent text.', {
        reviewed: false, authorKind: 'agent', authorTokenId: 'tok-9', authorName: 'Claude',
      });
      svc.override({ connectionId: A, sharedNoteId: agent.id, patch: { hidden: true } });
      const donor = set(conn(B), 'Donor.');
      corrupt(agent.id, donor.id);
      expect(svc.deleteUnreviewed('tok-9', 1)).toEqual({ deleted: 1 });
      expect(hiddenCount(A)).toBe(0);
    });
  });

  describe('events fire after the change has committed', () => {
    it('tells nobody from inside a Family change, and then tells every Connection it moved', () => {
      const familyId = families.create({ name: 'Shop', memberIds: [A, B] }).id;
      set(fam(familyId), 'Shared wording.');
      events.length = 0;
      emittedInTransaction.length = 0;

      families.setMembership({ connectionIds: [A], familyId: null, keepAsLocal: true });
      expect(events).toEqual([{ connectionId: A }]);
      families.delete({ id: familyId, keepAsLocal: true });
      expect(events).toEqual([{ connectionId: A }, { connectionId: B }]);
      families.create({ name: 'Again', memberIds: [A, C] });
      expect(events.slice(2)).toEqual([{ connectionId: A }, { connectionId: C }]);
      expect(emittedInTransaction.every((open) => !open)).toBe(true);
    });

    it('tells nobody when the Family change is rolled back', () => {
      const familyId = families.create({ name: 'Shop', memberIds: [A] }).id;
      set(fam(familyId), 'Shared wording.');
      events.length = 0;
      vi.spyOn(svc, 'write').mockImplementation(() => {
        throw new Error('sealing failed');
      });
      expect(() => families.setMembership({ connectionIds: [A], familyId: null, keepAsLocal: true })).toThrow('sealing failed');
      expect(() => families.delete({ id: familyId, keepAsLocal: true })).toThrow('sealing failed');
      expect(events).toEqual([]);
      vi.restoreAllMocks();
    });
  });

  describe('a failed Notes copy rolls the whole Family change back', () => {
    let familyId: string;
    const count = (sql: string, ...params: string[]) => (tmp.db.prepare(sql).get(...params) as { n: number }).n;
    const rules = (owner: 'connection_id' | 'family_id') =>
      count(`SELECT COUNT(*) AS n FROM reference_rules WHERE ${owner} IS NOT NULL`);
    const summaries = (owner: 'connection_id' | 'family_id') =>
      count(`SELECT COUNT(*) AS n FROM row_summaries WHERE ${owner} IS NOT NULL`);
    const notes = (owner: 'connection_id' | 'family_id') =>
      count(`SELECT COUNT(*) AS n FROM notes WHERE ${owner} IS NOT NULL`);

    /** Lets the first Connection's copy through and fails the next one's, so there is something to undo. */
    function failOnSecondConnection(): void {
      const real = svc.write.bind(svc);
      const seen = new Set<string>();
      vi.spyOn(svc, 'write').mockImplementation((owner, target, content, author) => {
        if ('connectionId' in owner) {
          seen.add(owner.connectionId);
          if (seen.size > 1) throw new Error('sealing failed');
        }
        return real(owner, target, content, author);
      });
    }

    beforeEach(() => {
      familyId = families.create({ name: 'Shop', memberIds: [A, B] }).id;
      tmp.db
        .prepare(
          `INSERT INTO reference_rules
             (id, connection_id, family_id, source_db, source_collection, source_field,
              target_db, target_collection, created_at, updated_at)
           VALUES ('rule-1', NULL, ?, 'shop', 'orders', 'customer_id', 'shop', 'customers', 'x', 'x')`,
        )
        .run(familyId);
      new RowSummaryRepo(tmp.db).upsert({
        id: 'sum-1',
        owner: fam(familyId),
        dbName: 'shop',
        collection: 'orders',
        fields: ['total'],
        updatedAt: 'x',
      });
      set(fam(familyId), 'Shared on orders.');
      set(fam(familyId), 'Shared on users.', { collection: 'users' });
      const toHide = svc.effective(A).find((n) => n.collection === 'users');
      svc.override({ connectionId: A, sharedNoteId: toHide?.id ?? 'missing', patch: { hidden: true } });
      svc.override({ connectionId: B, sharedNoteId: toHide?.id ?? 'missing', patch: { hidden: true } });
      events.length = 0;
    });
    afterEach(() => vi.restoreAllMocks());

    function expectUntouched(): void {
      expect(families.list().find((f) => f.id === familyId)?.memberIds.slice().sort((a, b) => a.localeCompare(b))).toEqual([A, B]);
      expect(rules('connection_id')).toBe(0);
      expect(rules('family_id')).toBe(1);
      expect(summaries('connection_id')).toBe(0);
      expect(summaries('family_id')).toBe(1);
      expect(notes('family_id')).toBe(2);
      // Only the two hidden Overrides: no copy of a shared Note was left behind.
      expect(notes('connection_id')).toBe(2);
      expect(hiddenCount(A)).toBe(1);
      expect(hiddenCount(B)).toBe(1);
      expect(events).toEqual([]);
    }

    it('on leaving the Family with keep', () => {
      failOnSecondConnection();
      expect(() => families.setMembership({ connectionIds: [A, B], familyId: null, keepAsLocal: true })).toThrow('sealing failed');
      expectUntouched();
    });

    it('on deleting the Family with keep', () => {
      failOnSecondConnection();
      expect(() => families.delete({ id: familyId, keepAsLocal: true })).toThrow('sealing failed');
      expectUntouched();
    });
  });

  describe('delete and review', () => {
    it('deletes one Note by id, tells its owner, and refuses an unknown id', () => {
      const note = set(conn(A), 'Gone soon.');
      events.length = 0;
      svc.delete(note.id);
      expect(svc.effective(A)).toEqual([]);
      expect(events).toEqual([{ connectionId: A }]);
      expect(() => svc.delete(note.id)).toThrow(NotFoundError);
    });

    it('marks an Unreviewed Note reviewed and keeps the Agent as its author', () => {
      const note = svc.write(conn(A), { dbName: 'shop', collection: 'orders', field: '' }, 'Agent text.', {
        reviewed: false, authorKind: 'agent', authorTokenId: 'tok-1', authorName: 'Claude',
      });
      const kept = svc.review(note.id, note.updatedAt);
      expect(kept).toMatchObject({ reviewed: true, authorKind: 'agent', authorTokenId: 'tok-1', authorName: 'Claude', text: 'Agent text.' });
      expect(svc.listUnreviewed()).toEqual([]);
      expect(() => svc.review('nope', note.updatedAt)).toThrow(NotFoundError);
    });

    it('refuses Keep with CONFLICT when the Agent replaced its Unreviewed Note after the user was shown it, and marks nothing', () => {
      const target = { dbName: 'shop', collection: 'orders', field: '' };
      const agent = { reviewed: false, authorKind: 'agent' as const, authorTokenId: 'tok-1', authorName: 'Claude' };
      const shown = svc.write(conn(A), target, 'Text the user read.', agent);
      const replaced = svc.write(conn(A), target, 'Different text, never seen.', agent);
      expect(replaced.id).toBe(shown.id);
      expect(replaced.updatedAt).not.toBe(shown.updatedAt);
      events.length = 0;

      expect(() => svc.review(shown.id, shown.updatedAt)).toThrow(expect.objectContaining({ code: 'CONFLICT', details: { reason: 'changed' } }));
      expect(raw(shown.id)).toMatchObject({ reviewed: 0, updated_at: replaced.updatedAt });
      expect(svc.listUnreviewed().map((n) => n.text)).toEqual(['Different text, never seen.']);
      expect(events).toEqual([]);

      // Keeping what the user is now shown works.
      expect(svc.review(shown.id, replaced.updatedAt)).toMatchObject({ reviewed: true, text: 'Different text, never seen.' });
    });

    it('leaves an Unreviewed Note whose text cannot be opened unreviewed when review fails, and tells nobody', () => {
      const agent = svc.write(conn(A), { dbName: 'shop', collection: 'orders', field: '' }, 'Agent text.', {
        reviewed: false, authorKind: 'agent', authorTokenId: 'tok-1', authorName: 'Claude',
      });
      const donor = set(conn(A), 'Donor.', { collection: 'donors' });
      tmp.db.prepare('UPDATE notes SET body = ? WHERE id = ?').run(raw(donor.id).body, agent.id);
      events.length = 0;
      expect(() => svc.review(agent.id, agent.updatedAt)).toThrow(/could not be decrypted/);
      // The failed review changed nothing: still Unreviewed, still the Agent's.
      expect(raw(agent.id)).toMatchObject({ reviewed: 0, author_kind: 'agent', updated_at: agent.updatedAt });
      expect(events).toEqual([]);
    });
  });

  describe('Unreviewed Notes', () => {
    const agentWrite = (owner: SettingOwner, tokenId: string, collection: string) =>
      svc.write(owner, { dbName: 'shop', collection, field: '' }, `Text for ${collection}.`, {
        reviewed: false,
        authorKind: 'agent',
        authorTokenId: tokenId,
        authorName: `Agent ${tokenId}`,
      });

    it('lists, counts and deletes one Agent\'s Unreviewed Notes across owners, leaving everything else', () => {
      const familyId = families.create({ name: 'Shop', memberIds: [A] }).id;
      agentWrite(conn(A), 'tok-1', 'orders');
      agentWrite(fam(familyId), 'tok-1', 'users');
      agentWrite(conn(B), 'tok-2', 'orders');
      const reviewedByAgent = agentWrite(conn(C), 'tok-1', 'orders');
      svc.review(reviewedByAgent.id, reviewedByAgent.updatedAt);
      set(conn(A), 'The user\'s own.', { collection: 'items' });

      expect(svc.listUnreviewed().map((n) => n.authorTokenId).sort((a, b) => (a ?? '').localeCompare(b ?? ''))).toEqual(['tok-1', 'tok-1', 'tok-2']);
      expect(svc.listUnreviewed('tok-1').map((n) => n.text).sort((a, b) => a.localeCompare(b))).toEqual(['Text for orders.', 'Text for users.']);
      expect(svc.listUnreviewed('tok-1').every((n) => !n.reviewed && n.text.length > 0)).toBe(true);
      expect(repo.countUnreviewedByToken('tok-1')).toBe(2);
      expect(repo.countUnreviewedByToken('tok-2')).toBe(1);
      expect(repo.countUnreviewedByToken('nobody')).toBe(0);

      events.length = 0;
      expect(svc.deleteUnreviewed('tok-1', 2)).toEqual({ deleted: 2 });
      expect(events).toEqual([{}]);
      expect(svc.listUnreviewed().map((n) => n.authorTokenId)).toEqual(['tok-2']);
      // The reviewed Note the same Agent wrote, and the user's own, stay.
      expect(svc.effective(C).map((n) => n.id)).toEqual([reviewedByAgent.id]);
      expect(svc.effective(A).map((n) => n.text)).toEqual(['The user\'s own.']);

      events.length = 0;
      expect(svc.deleteUnreviewed('tok-1', 0)).toEqual({ deleted: 0 });
      expect(events).toEqual([]);
    });

    it('deletes nothing and answers CONFLICT when the Agent has a different number of Unreviewed Notes than the user confirmed', () => {
      agentWrite(conn(A), 'tok-1', 'orders');
      agentWrite(conn(A), 'tok-1', 'users');
      events.length = 0;
      expect(() => svc.deleteUnreviewed('tok-1', 1)).toThrow(expect.objectContaining({ code: 'CONFLICT' }));
      expect(() => svc.deleteUnreviewed('tok-1', 3)).toThrow(expect.objectContaining({ code: 'CONFLICT' }));
      expect(svc.listUnreviewed('tok-1')).toHaveLength(2);
      expect(events).toEqual([]);
    });

    it('lists how many of an Agent\'s Unreviewed Notes cannot be opened, and Delete all removes them with the rest', () => {
      agentWrite(conn(A), 'tok-1', 'orders');
      const broken = agentWrite(conn(A), 'tok-1', 'users');
      const brokenOther = agentWrite(conn(B), 'tok-2', 'users');
      const donor = set(conn(A), 'Donor.', { collection: 'donors' });
      for (const id of [broken.id, brokenOther.id]) tmp.db.prepare('UPDATE notes SET body = ? WHERE id = ?').run(raw(donor.id).body, id);

      const report = svc.listUnreviewedReport();
      expect(report.notes.map((n) => n.text)).toEqual(['Text for orders.']);
      expect(report.unreadable).toEqual([{ tokenId: 'tok-1', count: 1 }, { tokenId: 'tok-2', count: 1 }]);
      expect(svc.listUnreviewedReport('tok-1').unreadable).toEqual([{ tokenId: 'tok-1', count: 1 }]);

      // The user confirms readable + unreadable: 2.
      expect(svc.deleteUnreviewed('tok-1', 2)).toEqual({ deleted: 2 });
      expect(raw(broken.id)).toBeUndefined();
      expect(svc.listUnreviewedReport('tok-1')).toEqual({ notes: [], unreadable: [] });
      // Readable alone (1) is not the total any more: the confirmed count must match what is stored.
      expect(() => svc.deleteUnreviewed('tok-2', 0)).toThrow(expect.objectContaining({ code: 'CONFLICT' }));
      expect(raw(brokenOther.id)).toBeDefined();
      expect(svc.deleteUnreviewed('tok-2', 1)).toEqual({ deleted: 1 });
    });

    it('survives its Agent: no token table is consulted, so a Note written by a token that no longer exists stays', () => {
      agentWrite(conn(A), 'revoked-token', 'orders');
      expect(svc.listUnreviewed('revoked-token')).toHaveLength(1);
    });
  });

  describe('copyToCollection', () => {
    it('copies the visible Notes of a Collection to the new name, each to its own owner, and moves nothing', () => {
      const familyId = families.create({ name: 'Shop', memberIds: [A] }).id;
      set(fam(familyId), 'Shared collection note.');
      set(fam(familyId), 'Shared sku.', { field: 'sku' });
      set(conn(A), 'Local total.', { field: 'total' });
      const hideMe = set(fam(familyId), 'Hidden on A.', { field: 'secret' });
      svc.override({ connectionId: A, sharedNoteId: hideMe.id, patch: { hidden: true } });
      set(conn(A), 'The database note.', { collection: '' });
      set(conn(A), 'Another collection.', { collection: 'users' });
      events.length = 0;

      expect(svc.copyToCollection({ connectionId: A, dbName: 'shop', from: 'orders', to: 'orders_v2' })).toEqual({ copied: 3, skipped: 0 });

      const copies = svc.effective(A, 'shop', 'orders_v2');
      expect(copies.map((n) => [n.field, n.text, n.origin])).toEqual([
        ['', 'Shared collection note.', 'shared'],
        ['sku', 'Shared sku.', 'shared'],
        ['total', 'Local total.', 'local'],
      ]);
      // The shared ones went to the Family, so a second member sees them too.
      expect(tmp.db.prepare("SELECT COUNT(*) AS n FROM notes WHERE family_id = ? AND collection = 'orders_v2'").get(familyId)).toEqual({ n: 2 });
      // The old Collection keeps everything, hidden Override included.
      expect(svc.effective(A, 'shop', 'orders')).toHaveLength(4);
      expect(events).toEqual(expect.arrayContaining([{ connectionId: A }, { familyId }]));
      // Neighbouring Collections and the Database Note are untouched.
      expect(svc.effective(A, 'shop', 'users')).toHaveLength(1);
      expect(svc.effective(A, 'shop').filter((n) => n.collection === '')).toHaveLength(1);
    });

    it('skips a target the owner already has a Note on, and never replaces it', () => {
      set(conn(A), 'Old collection note.');
      set(conn(A), 'Old sku.', { field: 'sku' });
      set(conn(A), 'Already on the new name.', { collection: 'orders_v2' });
      expect(svc.copyToCollection({ connectionId: A, dbName: 'shop', from: 'orders', to: 'orders_v2' })).toEqual({ copied: 1, skipped: 1 });
      expect(svc.effective(A, 'shop', 'orders_v2').map((n) => [n.field, n.text])).toEqual([
        ['', 'Already on the new name.'],
        ['sku', 'Old sku.'],
      ]);
    });

    it('keeps the reviewed mark and the Agent as author on the copy', () => {
      svc.write(conn(A), { dbName: 'shop', collection: 'orders', field: '' }, 'Agent text.', { reviewed: false, authorKind: 'agent', authorTokenId: 'tok-1', authorName: 'Claude' });
      svc.copyToCollection({ connectionId: A, dbName: 'shop', from: 'orders', to: 'orders_v2' });
      expect(svc.effective(A, 'shop', 'orders_v2')[0]).toMatchObject({ reviewed: false, authorKind: 'agent', authorTokenId: 'tok-1', authorName: 'Claude' });
    });

    it('copies nothing and says so when the Collection has no Notes', () => {
      expect(svc.copyToCollection({ connectionId: A, dbName: 'shop', from: 'orders', to: 'orders_v2' })).toEqual({ copied: 0, skipped: 0 });
      expect(events).toEqual([]);
    });

    it('refuses an unknown Connection, the same name and an invalid new name', () => {
      expect(() => svc.copyToCollection({ connectionId: 'nope', dbName: 'shop', from: 'a', to: 'b' })).toThrow(NotFoundError);
      expect(() => svc.copyToCollection({ connectionId: A, dbName: 'shop', from: 'a', to: 'a' })).toThrow(ValidationError);
      expect(() => svc.copyToCollection({ connectionId: A, dbName: 'shop', from: 'a', to: 'b\u0000' })).toThrow(ValidationError);
    });

    it('rolls the whole copy back when one write fails', () => {
      set(conn(A), 'One.');
      set(conn(A), 'Two.', { field: 'sku' });
      const original = svc.write.bind(svc);
      let calls = 0;
      vi.spyOn(svc, 'write').mockImplementation((...args: Parameters<typeof original>) => {
        calls += 1;
        if (calls === 2) throw new Error('disk full');
        return original(...args);
      });
      expect(() => svc.copyToCollection({ connectionId: A, dbName: 'shop', from: 'orders', to: 'orders_v2' })).toThrow('disk full');
      expect(svc.effective(A, 'shop', 'orders_v2')).toEqual([]);
    });
  });

  describe('effective filters', () => {
    it('with only a Database, returns its Note and every Note under it; with a Collection, that Collection and its fields only', () => {
      svc.set({ owner: conn(A), dbName: 'shop', text: 'db' });
      set(conn(A), 'orders');
      set(conn(A), 'sku', { field: 'sku' });
      set(conn(A), 'users', { collection: 'users' });
      set(conn(A), 'other db', { dbName: 'crm' });
      const texts = (list: EffectiveNote[]) => list.map((n) => n.text);
      expect(texts(svc.effective(A, 'shop'))).toEqual(['db', 'orders', 'sku', 'users']);
      expect(texts(svc.effective(A, 'shop', 'orders'))).toEqual(['orders', 'sku']);
      expect(texts(svc.effective(A))).toEqual(['other db', 'db', 'orders', 'sku', 'users']);
      expect(svc.list({ connectionId: A, dbName: 'crm' }).map((n) => n.text)).toEqual(['other db']);
    });

    it('returns an empty list for a Connection that does not exist', () => {
      expect(svc.effective('nope')).toEqual([]);
    });
  });

  describe('what a Family view reads', () => {
    it('lists the Family\'s own Notes, settings and overrides naming each member that holds its own row', () => {
      const familyId = families.create({ name: 'Shop', memberIds: [A, B, C] }).id;
      const orders = set(fam(familyId), 'Shared orders.');
      const users = set(fam(familyId), 'Shared users.', { collection: 'users' });
      set(fam(familyId), 'Nobody overrides this.', { collection: 'carts' });
      svc.override({ connectionId: A, sharedNoteId: orders.id, patch: { text: 'Alpha.' } });
      svc.override({ connectionId: C, sharedNoteId: orders.id, patch: { hidden: true } });
      svc.override({ connectionId: B, sharedNoteId: users.id, patch: { text: 'Bravo.' } });
      set(conn(A), 'Local only.', { collection: 'elsewhere' });

      expect(families.settings(familyId).notes.map((n) => n.text)).toEqual([
        'Nobody overrides this.',
        'Shared orders.',
        'Shared users.',
      ]);
      const byNote = new Map(families.overrides(familyId).notes.map((o) => [o.noteId, o.connectionIds]));
      expect(byNote.get(orders.id)).toEqual([A, C]);
      expect(byNote.get(users.id)).toEqual([B]);
      expect(byNote.size).toBe(2);
    });

    it('counts a member whose own row cannot be opened, and skips a shared Note that cannot', () => {
      const familyId = families.create({ name: 'Shop', memberIds: [A] }).id;
      const orders = set(fam(familyId), 'Shared orders.');
      const mine = set(conn(A), 'Mine.');
      const donor = set(conn(A), 'Donor.', { collection: 'donors' });
      tmp.db.prepare('UPDATE notes SET body = ? WHERE id = ?').run(raw(donor.id).body, mine.id);
      const brokenShared = set(fam(familyId), 'Broken.', { collection: 'users' });
      tmp.db.prepare('UPDATE notes SET body = ? WHERE id = ?').run(raw(donor.id).body, brokenShared.id);
      warn.mockClear();
      expect(families.overrides(familyId).notes).toEqual([{ noteId: orders.id, connectionIds: [A] }]);
      expect(families.settings(familyId).notes.map((n) => n.id)).toEqual([orders.id]);
    });
  });
});
