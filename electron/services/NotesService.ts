import { randomUUID } from 'node:crypto';
import type {
  EffectiveNote,
  FamilyNoteOverride,
  Note,
  NoteValueDetails,
  NoteValueKind,
  NotesChangedEvent,
  NotesCopyResult,
  NotesCopyToCollectionInput,
  NotesListInput,
  NotesOverrideInput,
  NotesSetInput,
  SettingOwner,
  UnreviewedNotesList,
} from '@shared/types';
import { AppError, ConflictError, NotFoundError, ValidationError } from '../errors.ts';
import type { NoteAuthor, NoteLocation, NotesRepo } from '../db/repositories/NotesRepo.ts';
import { effectiveNotes, noteKey, visibleNotes } from './effectiveNotes.ts';
import { noteTargetProblem, noteTextProblem, normalizeNoteText, scanNoteValues } from './noteText.ts';

export interface NotesServiceDeps {
  repo: NotesRepo;
  /** Tells the renderer to list again; carries no text. */
  emit: (event: NotesChangedEvent) => void;
  now?: () => Date;
}

/** A Family's row for a target: no `text` when it cannot be opened. */
export interface FamilyNoteSlot extends NoteTarget {
  text?: string;
  reviewed?: boolean;
}

/** What a Note says to write: text, or nothing because the row hides a shared Note on one Connection. */
export type NoteWriteContent = string | { hidden: true };

export interface NoteTarget {
  dbName: string;
  collection: string;
  field: string;
}

/** A Note written by the user in L'Atelier: seen by definition. */
const USER: NoteAuthor = { reviewed: true, authorKind: 'user', authorTokenId: null, authorName: null };

const KIND_PHRASE: Record<NoteValueKind, string> = {
  email: 'an email address',
  objectId: 'an ObjectId',
  uuid: 'a UUID',
  digits: 'a long number',
};

function valueMessage(kinds: NoteValueKind[]): string {
  return `This looks like it contains ${kinds.map((k) => KIND_PHRASE[k]).join(' and ')}. Notes describe data and should not contain it.`;
}

function eventFor(owner: SettingOwner): NotesChangedEvent {
  return 'connectionId' in owner ? { connectionId: owner.connectionId } : { familyId: owner.familyId };
}

function authorOf(note: Note): NoteAuthor {
  const { reviewed, authorKind, authorTokenId, authorName } = note;
  return { reviewed, authorKind, authorTokenId, authorName };
}

/**
 * Notes (X31): short plain texts on a Database, a Collection or a field,
 * owned by a Connection or its Family. Every surface reads through
 * `effective()`; every row is written through `write()`.
 */
export class NotesService {
  private repo: NotesRepo;
  private emit: (event: NotesChangedEvent) => void;
  private now: () => Date;

  constructor(deps: NotesServiceDeps) {
    this.repo = deps.repo;
    this.emit = deps.emit;
    this.now = deps.now ?? (() => new Date());
  }

  /**
   * What a Connection reads: its own Notes, then its Family's it does not
   * override, hidden Overrides included (Structure offers Reset on them).
   * The only reader: a surface that shows Notes drops hidden ones with
   * `visibleNotes`. With only `dbName`, the Database's Note and every Note
   * under it; with a `collection` too, that Collection's Note and its fields'.
   */
  effective(connectionId: string, dbName?: string, collection?: string): EffectiveNote[] {
    const familyId = this.repo.familyIdOfConnection(connectionId);
    const filter = dbName === undefined ? {} : collection === undefined ? { dbName } : { dbName, collection };
    return effectiveNotes(
      this.repo.listByOwner({ connectionId }, filter),
      familyId === null ? [] : this.repo.listByOwner({ familyId }, filter),
    );
  }

  list(input: NotesListInput): EffectiveNote[] {
    return this.effective(input.connectionId, input.dbName, input.collection);
  }

  /**
   * The one writer of a `notes` row: creates the owner's Note for a target or
   * replaces it, sealing the text under the row's own id. It checks the target
   * and the text but runs no value scan: each caller decides what a hit means.
   * It does not emit; the caller does, once its whole change is done.
   */
  write(owner: SettingOwner, target: NoteTarget, content: NoteWriteContent, author: NoteAuthor): Note {
    const targetProblem = noteTargetProblem(target);
    if (targetProblem !== null) throw new ValidationError(targetProblem, { field: 'target' });
    this.assertOwnerExists(owner);
    const stored = this.storedContent(owner, content);
    // Found without opening the text: a row whose cell cannot be decrypted is replaced, not an error.
    const existingId = this.repo.findIdByTarget(owner, target.dbName, target.collection, target.field);
    const now = this.now().toISOString();
    if (existingId !== null) return this.repo.rewrite(existingId, { content: stored, author, updatedAt: now });
    return this.repo.insert({
      id: randomUUID(),
      owner,
      dbName: target.dbName,
      collection: target.collection,
      field: target.field,
      content: stored,
      author,
      createdAt: now,
      updatedAt: now,
    });
  }

  /**
   * The user's save: creates the owner's Note for the target or replaces it,
   * and makes the user its author, reviewed. A value the scan finds is refused
   * with the kinds, until the user chooses Save anyway.
   */
  set(input: NotesSetInput): Note {
    const text = this.checkedText(input.text, input.allowDetected === true);
    const note = this.write(
      input.owner,
      { dbName: input.dbName, collection: input.collection ?? '', field: input.field ?? '' },
      text,
      USER,
    );
    this.emit(eventFor(input.owner));
    return note;
  }

  /**
   * Replace a shared Note on one Connection, or hide it there. The Override is
   * a Connection-owned row with the shared Note's target; asking again for the
   * same target updates it.
   */
  override(input: NotesOverrideInput): Note {
    // Located without opening the text, so a shared Note that cannot be opened is refused below in words, not by a decryption error.
    const shared = this.locateOrThrow(input.sharedNoteId);
    if (!('familyId' in shared.owner)) {
      throw new ValidationError(`note ${shared.id} is not a shared note`);
    }
    this.assertReadable(shared.id);
    if (!this.repo.connectionExists(input.connectionId)) {
      throw new NotFoundError(`connection ${input.connectionId} not found`);
    }
    if (this.repo.familyIdOfConnection(input.connectionId) !== shared.owner.familyId) {
      throw new ValidationError(`note ${shared.id} is not shared with connection ${input.connectionId}`);
    }
    const content: NoteWriteContent =
      'hidden' in input.patch
        ? { hidden: true }
        : this.checkedText(input.patch.text, input.patch.allowDetected === true);
    const note = this.write(
      { connectionId: input.connectionId },
      { dbName: shared.dbName, collection: shared.collection, field: shared.field },
      content,
      USER,
    );
    this.emit({ connectionId: input.connectionId });
    return note;
  }

  /** Delete a Connection's Override so the shared Note takes over again. */
  resetToShared(id: string): void {
    const note = this.locateOrThrow(id);
    if (!('connectionId' in note.owner)) {
      throw new ValidationError(`note ${id} is not owned by a connection`);
    }
    const familyId = this.repo.familyIdOfConnection(note.owner.connectionId);
    const shared =
      familyId === null ? null : this.repo.findIdByTarget({ familyId }, note.dbName, note.collection, note.field);
    if (shared === null) throw new ValidationError(`note ${id} does not override a shared note`);
    this.repo.deleteById(id);
    this.emit(eventFor(note.owner));
  }

  /**
   * Deletes a Note, whether or not its text can be opened. Deleting a shared
   * Note also deletes the hidden Overrides that hid it, in the same
   * transaction: with nothing left to hide they would only be unlisted rows
   * that hide whatever shared Note is written there next.
   */
  delete(id: string): void {
    const note = this.locateOrThrow(id);
    const freed = this.repo.transaction(() => {
      const connectionIds = this.dropHiddenOverridesUnder(note);
      this.repo.deleteById(id);
      return connectionIds;
    });
    this.emit(eventFor(note.owner));
    this.notifyConnections(freed);
  }

  /**
   * The user keeps an Unreviewed Note: it stops being marked, and the Agent
   * stays its author. `seenUpdatedAt` is the version the user looked at; when
   * the Agent replaced the text since, this is a CONFLICT and nothing is marked.
   */
  review(id: string, seenUpdatedAt: string): Note {
    const note = this.repo.transaction(() => this.repo.markReviewed(id, seenUpdatedAt, this.now().toISOString()));
    this.emit(eventFor(note.owner));
    return note;
  }

  /** A Family's own Notes, text opened; one that cannot be opened is skipped and logged. */
  listFamilyNotes(familyId: string): Note[] {
    return this.repo.listByOwner({ familyId });
  }

  /**
   * Every row a Family owns, for an Apply to compare with: the text of one that
   * can be opened, none for one that cannot. Rows are located without opening
   * their text, so an unreadable one still occupies its target.
   */
  familyNoteSlots(familyId: string): FamilyNoteSlot[] {
    const readable = new Map(this.repo.listByOwner({ familyId }).map((n) => [n.id, n]));
    return this.repo.locateByOwner({ familyId }).map((loc) => {
      const note = readable.get(loc.id);
      const slot: FamilyNoteSlot = { dbName: loc.dbName, collection: loc.collection, field: loc.field };
      if (note === undefined) return slot;
      return { ...slot, text: note.text, reviewed: note.reviewed };
    });
  }

  /**
   * For each shared Note of a Family, the members holding their own row for its
   * target: an Override or a hidden Override. A Note nobody overrides is left
   * out. A member's rows are read without opening their text.
   */
  familyNoteOverrides(familyId: string, memberIds: readonly string[]): FamilyNoteOverride[] {
    const ownKeys = new Map(
      memberIds.map((m) => [m, new Set(this.repo.locateByOwner({ connectionId: m }).map(noteKey))]),
    );
    const out: FamilyNoteOverride[] = [];
    for (const shared of this.repo.listByOwner({ familyId })) {
      const key = noteKey(shared);
      const connectionIds = memberIds.filter((m) => ownKeys.get(m)?.has(key));
      if (connectionIds.length > 0) out.push({ noteId: shared.id, connectionIds: [...connectionIds] });
    }
    return out;
  }

  /** Where each of a Connection's own rows sits, hidden Overrides included, read without opening their text. */
  ownNoteTargets(connectionId: string): NoteTarget[] {
    return this.repo
      .locateByOwner({ connectionId })
      .map(({ dbName, collection, field }) => ({ dbName, collection, field }));
  }

  /**
   * A Family Export being applied (X24): the Family's Note for a target, new or
   * replaced, reviewed and authored by the user, because the user chose it
   * from a file they opened. No scan refusal: the caller counts what the scan
   * finds. The caller holds the transaction and calls `notifyFamily` after it.
   */
  applyFamilyNote(familyId: string, target: NoteTarget, text: string): Note {
    return this.write({ familyId }, target, text, USER);
  }

  /** Tells the renderer this Family's Notes changed. */
  notifyFamily(familyId: string): void {
    this.emit({ familyId });
  }

  /** Owner-level rows, text opened: every Agent's, or one Agent's. */
  listUnreviewed(tokenId?: string): Note[] {
    return this.repo.listUnreviewed(tokenId);
  }

  /** The same listing with, per Agent, how many Unreviewed Notes cannot be opened. */
  listUnreviewedReport(tokenId?: string): UnreviewedNotesList {
    return this.repo.listUnreviewedReport(tokenId);
  }

  /**
   * Deletes every Unreviewed Note one Agent saved, and the hidden Overrides of
   * any shared one among them. The user confirmed a count: when the Agent has a
   * different number now (it saved more, or one was kept), nothing is deleted
   * and the answer is CONFLICT, so the user never deletes notes they did not see.
   */
  deleteUnreviewed(tokenId: string, expected: number): { deleted: number } {
    const deleted = this.repo.transaction(() => {
      const now = this.repo.countUnreviewedByToken(tokenId);
      if (now !== expected) {
        throw new ConflictError(`The unreviewed notes changed since they were shown: ${expected} then, ${now} now`, { reason: 'changed' });
      }
      for (const note of this.repo.locateUnreviewedByToken(tokenId)) this.dropHiddenOverridesUnder(note);
      return this.repo.deleteUnreviewedByToken(tokenId);
    });
    // The rows can belong to many Connections and Families: an empty event says "list again".
    if (deleted > 0) this.emit({});
    return { deleted };
  }

  /**
   * After a rename: give the new Collection the visible Notes of the old one,
   * each to the owner that had it. A target the owner already has a Note on is
   * skipped, never replaced. Nothing is moved or deleted.
   */
  copyToCollection(input: NotesCopyToCollectionInput): NotesCopyResult {
    if (!this.repo.connectionExists(input.connectionId)) {
      throw new NotFoundError(`connection ${input.connectionId} not found`);
    }
    if (input.from === input.to) throw new ValidationError('the new collection name is the old one');
    const problem = noteTargetProblem({ dbName: input.dbName, collection: input.to });
    if (problem !== null) throw new ValidationError(problem, { field: 'to' });

    const touched = new Map<string, NotesChangedEvent>();
    let copied = 0;
    let skipped = 0;
    this.repo.transaction(() => {
      for (const note of visibleNotes(this.effective(input.connectionId, input.dbName, input.from))) {
        const target = { dbName: input.dbName, collection: input.to, field: note.field };
        if (this.repo.findIdByTarget(note.owner, target.dbName, target.collection, target.field) !== null) {
          skipped += 1;
          continue;
        }
        this.write(note.owner, target, note.text, authorOf(note));
        copied += 1;
        touched.set(JSON.stringify(note.owner), eventFor(note.owner));
      }
    });
    for (const event of touched.values()) this.emit(event);
    return { copied, skipped };
  }

  /**
   * "Keep" on leaving or deleting a Family (X31 §4): give a Connection a local
   * copy of every shared Note it has no row for. A row it already has, hidden
   * ones and ones whose text cannot be opened included, is an Override and
   * wins. A shared Note whose text cannot be opened is skipped, and the listing
   * logs it: a blob sealed under its own id cannot be given a new one without
   * opening it. The copy is sealed afresh and keeps `reviewed` and the author.
   * The caller holds the transaction and announces the change once it commits,
   * through `notifyConnections`.
   */
  copyFamilyToConnection(familyId: string, connectionId: string): number {
    const own = new Set(this.repo.locateByOwner({ connectionId }).map(noteKey));
    let copied = 0;
    for (const shared of this.repo.listByOwner({ familyId })) {
      if (own.has(noteKey(shared))) continue;
      this.write(
        { connectionId },
        { dbName: shared.dbName, collection: shared.collection, field: shared.field },
        shared.text,
        authorOf(shared),
      );
      copied += 1;
    }
    return copied;
  }

  /**
   * A Connection leaves its Family: the hidden Overrides it held no longer hide
   * anything, so they go. With "keep" the shared Note was copied as a local one
   * first, unless this row stood in the way: the Connection then reads no Note
   * there, as it did before. The caller holds the transaction.
   */
  dropHiddenOverrides(connectionId: string): number {
    return this.repo.deleteHiddenByConnection(connectionId);
  }

  /** Tells the renderer these Connections' Notes changed. Called once a Family change has committed. */
  notifyConnections(connectionIds: Iterable<string>): void {
    for (const connectionId of new Set(connectionIds)) this.emit({ connectionId });
  }

  /** Throws a `ValidationError` when the Note's text cannot be opened; any other failure passes. */
  private assertReadable(id: string): void {
    try {
      this.repo.findByIdOrThrow(id);
    } catch (err) {
      if (err instanceof AppError && err.code === 'COLUMN_DECRYPT_FAILED') {
        throw new ValidationError(`note ${id} cannot be read, so it cannot be overridden. Delete it or write it again.`);
      }
      throw err;
    }
  }

  private locateOrThrow(id: string): NoteLocation {
    const note = this.repo.locate(id);
    if (!note) throw new NotFoundError(`note ${id} not found`);
    return note;
  }

  /** The Connections whose hidden Override a shared Note's removal frees; none for a Connection's own Note. */
  private dropHiddenOverridesUnder(note: NoteLocation): string[] {
    if (!('familyId' in note.owner)) return [];
    return this.repo.deleteHiddenOverridesOf(note.owner.familyId, note.dbName, note.collection, note.field);
  }

  /** Trimmed text that passed the shared checks and, unless the user chose to go on, the value scan. */
  private checkedText(raw: string, allowDetected: boolean): string {
    const problem = noteTextProblem(raw);
    if (problem !== null) throw new ValidationError(problem, { field: 'text' });
    const text = normalizeNoteText(raw);
    const kinds = allowDetected ? [] : scanNoteValues(text);
    if (kinds.length > 0) {
      const details: NoteValueDetails = { kinds };
      throw new ValidationError(valueMessage(kinds), details);
    }
    return text;
  }

  private storedContent(owner: SettingOwner, content: NoteWriteContent): { text: string } | { hidden: true } {
    if (typeof content !== 'string') {
      if (!('connectionId' in owner)) throw new ValidationError('only a connection can hide a shared note');
      return content;
    }
    const problem = noteTextProblem(content);
    if (problem !== null) throw new ValidationError(problem, { field: 'text' });
    return { text: normalizeNoteText(content) };
  }

  private assertOwnerExists(owner: SettingOwner): void {
    if ('connectionId' in owner) {
      if (!this.repo.connectionExists(owner.connectionId)) {
        throw new NotFoundError(`connection ${owner.connectionId} not found`);
      }
    } else if (!this.repo.familyExists(owner.familyId)) {
      throw new NotFoundError(`family ${owner.familyId} not found`);
    }
  }
}
