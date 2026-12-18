/**
 * What a trusted Agent may save without asking (X31 §6.2), as one pure rule
 * over facts the service reads. Everything it refuses becomes a line of the
 * Agent's Note Proposal, never an error.
 */

/** An Agent may hold at most this many Unreviewed Notes; past it, its items wait for the user. */
export const MAX_UNREVIEWED_PER_AGENT = 200;

export interface EffectiveFacts {
  reviewed: boolean;
  /** The Agent that wrote it; null for the user. */
  authorTokenId: string | null;
  /**
   * Whether the row belongs to the owner the save would write: the Family
   * when the Connection is in one, otherwise the Connection. A row of the
   * other owner is not this Agent's to replace, or the save would leave an
   * Override behind.
   */
  sameOwnerAsSave: boolean;
}

export interface DirectSaveFacts {
  /** "Save Notes without asking" is on for this Agent, read at call time. */
  trusted: boolean;
  tokenId: string;
  /** The Note in effect on the target, hidden Overrides included; null when there is none. */
  effective: EffectiveFacts | null;
  /**
   * A stored row exists for the target that is not the very row being
   * replaced: the Family's (a hidden Override over it counts, as the Family
   * holds a Note), or one under the owner the save would write whose text
   * cannot be opened, so `effective` never showed it.
   */
  otherNoteStored: boolean;
  /** This Agent's Unreviewed Notes now, counting the ones this call already plans to save. */
  unreviewedCount: number;
}

/** Whether the save replaces this Agent's own Unreviewed Note in place, which does not grow its count. */
export function replacesOwn(facts: Pick<DirectSaveFacts, 'tokenId' | 'effective'>): boolean {
  const e = facts.effective;
  return e !== null && !e.reviewed && e.authorTokenId === facts.tokenId && e.sameOwnerAsSave;
}

/**
 * Saved directly only when the Agent is trusted, the target holds no Note or
 * only this Agent's own Unreviewed one of the same owner, no other row is
 * stored for it (in the Family above all), and the Agent is under its cap (replacing its own Note
 * does not count against it). It never replaces a reviewed Note, another
 * Agent's, or one the user hid, and never writes an Override.
 */
export function canSaveDirectly(facts: DirectSaveFacts): boolean {
  if (!facts.trusted) return false;
  const own = replacesOwn(facts);
  if (facts.effective !== null && !own) return false;
  if (facts.otherNoteStored) return false;
  return own || facts.unreviewedCount < MAX_UNREVIEWED_PER_AGENT;
}
