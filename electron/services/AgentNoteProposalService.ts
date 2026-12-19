import { randomUUID } from 'node:crypto';
import type {
  AgentNoteLineStatus,
  AgentNoteProposal,
  AgentNoteProposalLine,
  AgentNoteProposalDecideInput,
  AgentNoteProposalDecideResult,
  AgentNoteProposalEvent,
  AgentNoteProposalStatus,
  AgentNoteProposalsQuery,
  EffectiveNote,
  SettingOwner,
} from '@shared/types';
import type { AgentSessionIdentity } from '../agent/AgentGate.ts';
import { AgentToolError } from '../agent/errorMap.ts';
import { canSaveDirectly, replacesOwn } from '../agent/noteDirectSave.ts';
import {
  expiresAt,
  isOpen,
  limitReached,
  lineIsObsolete,
  linesLimitReached,
  MAX_LINES_PER_NOTE_PROPOSAL,
  MAX_OPEN_NOTE_PROPOSALS_PER_TOKEN,
  needsNewProposal,
  nextStatus,
  OPEN_NOTE_STATUSES,
  submitItemAction,
  suggestProposalSavedFor,
  suggestSavedFor,
  sweepEvent,
  touchTime,
} from '../agent/noteProposalLifecycle.ts';
import type { AgentNoteProposals, NoteSubmitPlan, SubmitNotesRequest } from '../agent/tools.ts';
import type { AgentNoteProposalRepo, NewNoteProposal, StoredNoteProposal } from '../db/repositories/AgentNoteProposalRepo.ts';
import type { AgentTokenRepo } from '../db/repositories/AgentTokenRepo.ts';
import type { NoteAuthor, NotesRepo } from '../db/repositories/NotesRepo.ts';
import { ConflictError, NotFoundError, ValidationError } from '../errors.ts';
import { noteKey } from './effectiveNotes.ts';
import type { NotesService, NoteTarget } from './NotesService.ts';

/** Who is submitting: the session's identity as the runner hands it to a tool. */
export type NoteProposalAuthor = Pick<AgentSessionIdentity, 'sessionId' | 'tokenId' | 'tokenName' | 'clientName'>;

/** The cap's refusal names Note Proposals: X28's are counted apart and have their own. */
export const NOTE_PROPOSAL_LIMIT_MESSAGE = `This Agent already has ${MAX_OPEN_NOTE_PROPOSALS_PER_TOKEN} open Note Proposals. Add to one of them (the same database or collection), or wait until the user decides some.`;

/** A Proposal is one Database or Collection; its lines are capped so a looping Agent cannot grow it without end. */
export const NOTE_PROPOSAL_LINES_MESSAGE = `This Note Proposal already holds ${MAX_LINES_PER_NOTE_PROPOSAL} lines, the most one can hold. Submit new text for fields it already has, or wait until the user decides it.`;

const MOVE_VERB = { later: 'set aside', reopen: 'reopened' } as const;

export interface AgentNoteProposalDeps {
  repo: AgentNoteProposalRepo;
  /** The one reader and writer of Notes: `effective` for what a Connection reads, `write` for every row. */
  notes: Pick<NotesService, 'effective' | 'write' | 'notifyFamily' | 'notifyConnections'>;
  /** Read without opening any text: which Family a Connection is in, which rows a target holds, how many Unreviewed Notes an Agent has. */
  notesRepo: Pick<NotesRepo, 'familyIdOfConnection' | 'findIdByTarget' | 'countUnreviewedByToken' | 'listByOwner'>;
  /** "Save Notes without asking" is read from the token row at call time. */
  tokenRepo: Pick<AgentTokenRepo, 'findById'>;
  connections: { findById(id: string): { id: string; name: string } | null };
  /** Pushes that a Note Proposal was added, changed or moved. */
  emit: (event: AgentNoteProposalEvent) => void;
  now?: () => number;
}

function sameOwner(a: SettingOwner, b: SettingOwner): boolean {
  if ('connectionId' in a) return 'connectionId' in b && a.connectionId === b.connectionId;
  return 'familyId' in b && a.familyId === b.familyId;
}

/** A Note an Agent wrote: not yet seen by the user when saved directly, reviewed once the user accepted it. */
function agentAuthor(tokenId: string, tokenName: string | null, reviewed: boolean): NoteAuthor {
  return { reviewed, authorKind: 'agent', authorTokenId: tokenId, authorName: tokenName };
}

/**
 * Note Proposals and trusted Agents (X31 §5.4, §5.5, §6). An Agent's Notes
 * wait in one open Proposal per Agent and target until the user decides, or
 * are saved Unreviewed when the user trusts that Agent and §6.2 allows it.
 * `decide` is the only path that writes a Note from a Proposal, and the user's
 * click reaches it through IPC. Every step from the checks to the plan is
 * synchronous, so nothing runs between them and the runner's commit.
 */
export class AgentNoteProposalService implements AgentNoteProposals {
  private deps: AgentNoteProposalDeps;

  constructor(deps: AgentNoteProposalDeps) {
    this.deps = deps;
  }

  private nowMs(): number {
    return (this.deps.now ?? Date.now)();
  }

  private nowIso(): string {
    return new Date(this.nowMs()).toISOString();
  }

  /**
   * Check 5 and the effect of `submit_notes`; the tool ran checks 1–4. Plans
   * every item and writes nothing: `commit` saves the Notes §6.2 allows and
   * files the rest as lines, in the runner's transaction with the call's Read
   * Log row.
   */
  submit(author: NoteProposalAuthor, input: SubmitNotesRequest): NoteSubmitPlan {
    // Expiry is lazy: a Proposal past its 30 days must not count toward the cap or take new lines.
    // Only this Agent's: the cap and the open Proposal it adds to are its own, and a call must not pay for every Agent's.
    this.sweep(author.tokenId);
    const connection = this.deps.connections.findById(input.connectionId);
    // The gate passed it a moment ago; a Connection deleted since reads as not shared, as the gate would say.
    if (connection === null) throw new AgentToolError('NOT_SHARED');
    const { connectionId, database, collection } = input;
    const trusted = this.deps.tokenRepo.findById(author.tokenId)?.save_notes_unreviewed === 1;
    const familyId = this.deps.notesRepo.familyIdOfConnection(connectionId);
    // A trusted Agent's Note is shared when the Connection is in a Family (X31 §6.2).
    const saveOwner: SettingOwner = familyId === null ? { connectionId } : { familyId };
    // Hidden Overrides included: a target the user hid holds a Note, so nothing is saved over it.
    const inEffect = new Map(
      this.deps.notes.effective(connectionId, database, collection === '' ? undefined : collection).map((n) => [noteKey(n), n]),
    );
    let unreviewed = this.deps.notesRepo.countUnreviewedByToken(author.tokenId);
    const saves: Array<{ target: NoteTarget; text: string }> = [];
    const lines: Array<{ field: string; text: string }> = [];
    const results: NoteSubmitPlan['results'] = [];

    for (const note of input.notes) {
      const target: NoteTarget = { dbName: database, collection, field: note.field };
      const effective = inEffect.get(noteKey(target)) ?? null;
      const facts = {
        trusted,
        tokenId: author.tokenId,
        effective:
          effective === null
            ? null
            : { reviewed: effective.reviewed, authorTokenId: effective.authorTokenId, sameOwnerAsSave: sameOwner(effective.owner, saveOwner) },
        otherNoteStored: this.otherNoteStored(target, connectionId, familyId, effective),
        unreviewedCount: unreviewed,
      };
      const action = submitItemAction({
        text: note.text,
        current: effective === null || effective.hidden ? null : effective.text,
        canSaveDirectly: canSaveDirectly(facts),
      });
      if (action === 'save') {
        if (!replacesOwn(facts)) unreviewed += 1;
        saves.push({ target, text: note.text });
        results.push({ index: note.index, outcome: 'saved' });
      } else if (action === 'line') {
        lines.push({ field: note.field, text: note.text });
        results.push({ index: note.index, outcome: 'waiting for the user' });
      } else {
        results.push({ index: note.index, outcome: 'unchanged' });
      }
    }

    const open = lines.length === 0 ? null : this.deps.repo.findOpen(author.tokenId, connectionId, database, collection);
    const held = open === null ? [] : this.deps.repo.lineFields(open.id);
    const added = lines.filter((line) => !held.includes(line.field)).length;
    if (linesLimitReached(held.length, added)) throw new AgentToolError('PROPOSAL_LIMIT', NOTE_PROPOSAL_LINES_MESSAGE);
    let created: NewNoteProposal | null = null;
    if (needsNewProposal({ hasOpenForTarget: open !== null, anyLine: lines.length > 0 })) {
      if (limitReached(this.deps.repo.countOpen(author.tokenId))) throw new AgentToolError('PROPOSAL_LIMIT', NOTE_PROPOSAL_LIMIT_MESSAGE);
      const createdAt = this.nowIso();
      created = {
        id: randomUUID(),
        connectionId,
        connectionName: connection.name,
        dbName: database,
        collection,
        tokenId: author.tokenId,
        tokenName: author.tokenName,
        sessionId: author.sessionId,
        clientName: author.clientName,
        createdAt,
        expiresAt: expiresAt(createdAt),
      };
    }
    const proposal = created ?? open;
    if (saves.length === 0 && proposal === null) return { results, proposalId: null };

    // Strictly after the last touch: a decide names the updatedAt the user saw, so a change must always move it.
    const touchedAt = open === null ? this.nowIso() : touchTime(this.nowMs(), open.updatedAt);
    return {
      results,
      proposalId: proposal === null ? null : proposal.id,
      commit: () => {
        for (const save of saves) {
          this.deps.notes.write(saveOwner, save.target, save.text, agentAuthor(author.tokenId, author.tokenName, false));
        }
        if (proposal === null) return;
        if (created !== null) this.deps.repo.insert(created);
        // Every touch restarts the 30 days and names the session that touched it last.
        else this.deps.repo.touch(proposal.id, { updatedAt: touchedAt, expiresAt: expiresAt(touchedAt) }, author);
        for (const line of lines) this.deps.repo.upsertLine(proposal.id, line.field, line.text);
      },
      afterCommit: () => {
        if (proposal !== null) this.deps.emit({ id: proposal.id, status: open === null ? 'pending' : open.status });
        if (saves.length > 0) this.notifyNotes(saveOwner);
      },
    };
  }

  /**
   * What `get_proposal` tells the Agent that filed a Note Proposal: its status
   * and each line's field and status, never a Note's text. null for an id
   * that is not one of this token's, so it reads exactly like none.
   */
  statusFor(
    tokenId: string,
    proposalId: string,
  ): { status: AgentNoteProposalStatus; lines: Array<{ field: string; status: AgentNoteLineStatus }> } | null {
    const row = this.deps.repo.findById(proposalId);
    if (row === null || row.tokenId !== tokenId) return null;
    const shown = this.refresh(row);
    return { status: shown.status, lines: this.deps.repo.lines(proposalId).map((l) => ({ field: l.field, status: l.status })) };
  }

  /**
   * Note Proposals with their lines, newest first, after expiry and the
   * obsolete rule are applied. Each line carries the Note in effect on its
   * target now, and each Proposal the Family its Connection is in now.
   */
  list(query: AgentNoteProposalsQuery): AgentNoteProposal[] {
    this.sweep();
    return this.deps.repo.list(query).map((row) => {
      const visible = this.visibleNotes(row);
      const familyId = this.deps.notesRepo.familyIdOfConnection(row.connectionId);
      const filter = row.collection === '' ? { dbName: row.dbName } : { dbName: row.dbName, collection: row.collection };
      const familyNotes = new Map(familyId === null ? [] : this.deps.notesRepo.listByOwner({ familyId }, filter).map((n) => [noteKey(n), n]));
      const lines = this.deps.repo.lines(row.id).map((line): AgentNoteProposalLine => {
        const target = { dbName: row.dbName, collection: row.collection, field: line.field };
        const current = visible.get(noteKey(target));
        // Any row, readable or not, hidden or not: the Connection keeps showing its own over the Family's.
        const connectionHoldsRow = this.deps.notesRepo.findIdByTarget({ connectionId: row.connectionId }, row.dbName, row.collection, line.field) !== null;
        const family = connectionHoldsRow ? familyNotes.get(noteKey(target)) : undefined;
        return {
          id: line.id,
          field: line.field,
          text: line.text,
          status: line.status,
          noteId: line.noteId,
          current: current === undefined ? null : { text: current.text, origin: current.origin, reviewed: current.reviewed },
          familyCurrent: family === undefined ? null : { text: family.text, reviewed: family.reviewed },
          suggestedSavedFor: suggestSavedFor({ inFamily: familyId !== null, connectionHoldsRow }),
        };
      });
      const pending = lines.filter((l) => l.status === 'pending').map((l) => l.suggestedSavedFor);
      return { ...row, familyId, suggestedSavedFor: suggestProposalSavedFor(familyId !== null, pending), lines };
    });
  }

  /**
   * Save ticked (X31 §5.5): each pending line whose field is ticked is written
   * as a Note for `savedFor`, reviewed, with the Agent as author, and every
   * other pending line is declined. The only path that writes a Note from a
   * Proposal. The text was scanned when it was submitted, so it is not
   * scanned again. One transaction: no Note without its accepted line. The
   * user decided on what they were shown: a Proposal whose `updatedAt` moved
   * since (the Agent replaced a line's text) answers CONFLICT and writes
   * nothing, so no text is saved that the user never saw.
   */
  decide(input: AgentNoteProposalDecideInput): AgentNoteProposalDecideResult {
    const row = this.refresh(this.found(input.id));
    if (!isOpen(row.status)) throw new ConflictError(`Note Proposal ${row.id} is ${row.status}, not open`, { reason: 'decided' });
    let owner: SettingOwner = { connectionId: row.connectionId };
    if (input.savedFor === 'family') {
      const familyId = this.deps.notesRepo.familyIdOfConnection(row.connectionId);
      if (familyId === null) throw new ValidationError(`connection ${row.connectionId} is in no Family`);
      owner = { familyId };
    }
    const ticked = new Set(input.acceptFields);
    const author = agentAuthor(row.tokenId, row.tokenName, true);
    let accepted = 0;
    let declined = 0;
    this.deps.repo.transaction(() => {
      // Compared and read inside the transaction, so the lines saved are the lines this updatedAt names.
      if (this.deps.repo.findById(row.id)?.updatedAt !== input.updatedAt) {
        throw new ConflictError(`Note Proposal ${row.id} changed since it was shown; list it again before saving`, { reason: 'changed' });
      }
      const lines = this.deps.repo.lines(row.id);
      const known = new Set(lines.map((l) => l.field));
      if (input.acceptFields.some((field) => !known.has(field))) {
        throw new ValidationError(`acceptFields names a field that is not a line of Note Proposal ${row.id}`, { field: 'acceptFields' });
      }
      for (const line of lines) {
        if (line.status !== 'pending') continue;
        // A line whose text cannot be opened has nothing to save: it is declined like an unticked one.
        if (ticked.has(line.field) && line.text !== null) {
          const note = this.deps.notes.write(owner, { dbName: row.dbName, collection: row.collection, field: line.field }, line.text, author);
          this.deps.repo.setLineStatus(line.id, 'accepted', note.id);
          accepted += 1;
        } else {
          this.deps.repo.setLineStatus(line.id, 'declined', null);
          declined += 1;
        }
      }
      if (!this.deps.repo.setStatus(row.id, OPEN_NOTE_STATUSES, 'decided', this.nowIso())) {
        throw new ConflictError(`Note Proposal ${row.id} is no longer open`, { reason: 'decided' });
      }
    });
    this.deps.emit({ id: row.id, status: 'decided' });
    if (accepted > 0) this.notifyNotes(owner);
    return { accepted, declined };
  }

  /** Not now: a pending Proposal is set aside. */
  later(id: string): { ok: true } {
    this.move(id, 'later');
    return { ok: true };
  }

  /** A Proposal set aside comes back to pending. */
  reopen(id: string): { ok: true } {
    this.move(id, 'reopen');
    return { ok: true };
  }

  /** Expires the Proposals that should be and marks the lines that became obsolete (X31 §5.5): every Agent's, or one's. */
  sweep(tokenId?: string): void {
    for (const row of this.deps.repo.listOpen(tokenId)) this.refresh(row);
  }

  private found(id: string): StoredNoteProposal {
    const row = this.deps.repo.findById(id);
    if (row === null) throw new NotFoundError(`Note Proposal ${id} not found`);
    return row;
  }

  private move(id: string, event: 'later' | 'reopen'): void {
    const row = this.refresh(this.found(id));
    const to = nextStatus(row.status, event);
    if (to === null || !this.deps.repo.setStatus(row.id, OPEN_NOTE_STATUSES, to, null)) {
      throw new ConflictError(`Note Proposal ${id} is ${row.status}; it cannot be ${MOVE_VERB[event]}`);
    }
    this.deps.emit({ id: row.id, status: to });
  }

  /**
   * The row as it reads once the rules the app applies on its own have run:
   * expired once its Connection is gone or its 30 days are up; otherwise each
   * pending line saying what its target's visible Note says becomes obsolete,
   * and a Proposal left with no pending line is decided.
   */
  private refresh(row: StoredNoteProposal): StoredNoteProposal {
    if (!isOpen(row.status)) return row;
    const connectionExists = this.deps.connections.findById(row.connectionId) !== null;
    if (sweepEvent({ status: row.status, expiresAt: row.expiresAt, connectionExists }, this.nowMs()) === 'expire') {
      return this.settle(row, 'expired');
    }
    const visible = this.visibleNotes(row);
    const lines = this.deps.repo.lines(row.id);
    let changed = false;
    this.deps.repo.transaction(() => {
      for (const line of lines) {
        if (line.status !== 'pending' || line.text === null) continue;
        const current = visible.get(noteKey({ dbName: row.dbName, collection: row.collection, field: line.field }));
        if (lineIsObsolete(line.text, current?.text ?? null)) {
          this.deps.repo.setLineStatus(line.id, 'obsolete', null);
          line.status = 'obsolete';
          changed = true;
        }
      }
    });
    if (lines.length > 0 && lines.every((l) => l.status !== 'pending')) return this.settle(row, 'decided');
    if (changed) this.deps.emit({ id: row.id, status: row.status });
    return row;
  }

  /** Closes an open Proposal on the app's own account, stamping `decided_at` so its 90 days start. */
  private settle(row: StoredNoteProposal, to: 'expired' | 'decided'): StoredNoteProposal {
    if (this.deps.repo.setStatus(row.id, OPEN_NOTE_STATUSES, to, this.nowIso())) this.deps.emit({ id: row.id, status: to });
    return this.deps.repo.findById(row.id) ?? row;
  }

  /** The Notes in effect on the Proposal's Database or Collection now, hidden ones left out: a hidden Note reads as none. */
  private visibleNotes(row: StoredNoteProposal): Map<string, EffectiveNote> {
    const all = this.deps.notes.effective(row.connectionId, row.dbName, row.collection === '' ? undefined : row.collection);
    return new Map(all.filter((n) => !n.hidden).map((n) => [noteKey(n), n]));
  }

  /**
   * Whether a row is stored for the target, on the Connection or in its
   * Family, besides the one the save would replace. `effective` shows most of
   * them; this also finds a row whose text cannot be opened, which the
   * resolver leaves out but which is still a Note the user holds.
   */
  private otherNoteStored(target: NoteTarget, connectionId: string, familyId: string | null, effective: EffectiveNote | null): boolean {
    const owners: SettingOwner[] = familyId === null ? [{ connectionId }] : [{ connectionId }, { familyId }];
    return owners.some((owner) => {
      const id = this.deps.notesRepo.findIdByTarget(owner, target.dbName, target.collection, target.field);
      return id !== null && id !== effective?.id;
    });
  }

  private notifyNotes(owner: SettingOwner): void {
    if ('familyId' in owner) this.deps.notes.notifyFamily(owner.familyId);
    else this.deps.notes.notifyConnections([owner.connectionId]);
  }
}
