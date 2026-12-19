import { describe, expect, it } from 'vitest';
import { canSaveDirectly, MAX_UNREVIEWED_PER_AGENT, replacesOwn, type DirectSaveFacts, type EffectiveFacts } from '../../electron/agent/noteDirectSave';

const ME = 'token-me';
const OTHER = 'token-other';

/** The effective Notes §6.2 tells apart, each as the service reads it. */
const EFFECTIVE: Record<string, EffectiveFacts | null> = {
  absent: null,
  userReviewed: { reviewed: true, authorTokenId: null, sameOwnerAsSave: true },
  ownUnreviewed: { reviewed: false, authorTokenId: ME, sameOwnerAsSave: true },
  ownUnreviewedOtherOwner: { reviewed: false, authorTokenId: ME, sameOwnerAsSave: false },
  otherAgentUnreviewed: { reviewed: false, authorTokenId: OTHER, sameOwnerAsSave: true },
  acceptedFromMe: { reviewed: true, authorTokenId: ME, sameOwnerAsSave: true },
};

const facts = (over: Partial<DirectSaveFacts>): DirectSaveFacts => ({
  trusted: true,
  tokenId: ME,
  effective: null,
  otherNoteStored: false,
  unreviewedCount: 0,
  ...over,
});

describe('what a trusted Agent saves without asking (X31 §6.2)', () => {
  it('saves only where no Note exists or its own Unreviewed one of the same owner does', () => {
    const saved = Object.entries(EFFECTIVE)
      .filter(([, effective]) => canSaveDirectly(facts({ effective })))
      .map(([name]) => name);
    expect(saved).toEqual(['absent', 'ownUnreviewed']);
  });

  it('never replaces a reviewed Note, one accepted from this Agent included, another Agent\u2019s, or one of the other owner', () => {
    for (const name of ['userReviewed', 'acceptedFromMe', 'otherAgentUnreviewed', 'ownUnreviewedOtherOwner']) {
      expect(canSaveDirectly(facts({ effective: EFFECTIVE[name]! })), name).toBe(false);
    }
  });

  it('saves nothing while trust is off, whatever else holds', () => {
    for (const effective of Object.values(EFFECTIVE)) {
      expect(canSaveDirectly(facts({ trusted: false, effective }))).toBe(false);
    }
  });

  describe('a Family row', () => {
    it('none: the save goes ahead', () => {
      expect(canSaveDirectly(facts({ otherNoteStored: false }))).toBe(true);
    });

    it('the very row being replaced is not another one', () => {
      expect(canSaveDirectly(facts({ effective: EFFECTIVE.ownUnreviewed!, otherNoteStored: false }))).toBe(true);
    });

    it('another row, a hidden Override over it included, turns the item into a line', () => {
      expect(canSaveDirectly(facts({ otherNoteStored: true }))).toBe(false);
      expect(canSaveDirectly(facts({ effective: EFFECTIVE.ownUnreviewed!, otherNoteStored: true }))).toBe(false);
    });
  });

  describe('the 200 cap', () => {
    it('lets the 200th through and stops the 201st', () => {
      expect(MAX_UNREVIEWED_PER_AGENT).toBe(200);
      expect(canSaveDirectly(facts({ unreviewedCount: 199 }))).toBe(true);
      expect(canSaveDirectly(facts({ unreviewedCount: 200 }))).toBe(false);
      expect(canSaveDirectly(facts({ unreviewedCount: 201 }))).toBe(false);
    });

    it('does not count replacing its own Unreviewed Note, which does not grow the count', () => {
      expect(canSaveDirectly(facts({ effective: EFFECTIVE.ownUnreviewed!, unreviewedCount: 200 }))).toBe(true);
      expect(canSaveDirectly(facts({ effective: EFFECTIVE.ownUnreviewed!, unreviewedCount: 500 }))).toBe(true);
    });
  });

  it('tells a replacement of its own Note from a new one', () => {
    const own = Object.entries(EFFECTIVE)
      .filter(([, effective]) => replacesOwn({ tokenId: ME, effective }))
      .map(([name]) => name);
    expect(own).toEqual(['ownUnreviewed']);
    expect(replacesOwn({ tokenId: OTHER, effective: EFFECTIVE.ownUnreviewed! })).toBe(false);
  });
});
