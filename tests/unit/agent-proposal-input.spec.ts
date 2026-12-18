import { describe, it, expect } from 'vitest';
import { AgentToolError } from '../../electron/agent/errorMap';
import {
  assertProposalFields,
  fieldPathProblem,
  getProposalInputSchema,
  listProposalsInputSchema,
  LIST_PROPOSALS_DEFAULT,
  LIST_PROPOSALS_MAX,
  PROPOSAL_STATUSES,
  MAX_FIELD_PATH,
  MAX_REASON,
  proposeInputSchema,
} from '../../electron/agent/proposalInput';

const CONN = '0f0e0d0c-0b0a-4908-8706-050403020100';
const valid = {
  connectionId: CONN,
  sourceDb: 'shop',
  sourceCollection: 'orders',
  sourceField: 'customerId',
  targetDb: 'shop',
  targetCollection: 'customers',
  reason: 'orders.customerId holds customer ids',
};

function refusal(fn: () => void): AgentToolError {
  try {
    fn();
  } catch (err) {
    if (err instanceof AgentToolError) return err;
    throw err;
  }
  throw new Error('expected a refusal');
}

describe('fieldPathProblem', () => {
  it('accepts a plain and a dotted path', () => {
    expect(fieldPathProblem('customerId')).toBeNull();
    expect(fieldPathProblem('billing.customer_id')).toBeNull();
    expect(fieldPathProblem('a1.b2')).toBeNull();
    expect(fieldPathProblem('x$')).toBeNull();
  });

  it('accepts 255 characters, what a saved rule holds, and refuses 256 and none', () => {
    expect(MAX_FIELD_PATH).toBe(255);
    expect(fieldPathProblem('a'.repeat(255))).toBeNull();
    expect(fieldPathProblem('a'.repeat(256))).toBe('must be 1 to 255 characters');
    expect(fieldPathProblem('')).toBe('must be 1 to 255 characters');
  });

  it('refuses an empty segment anywhere', () => {
    expect(fieldPathProblem('.a')).toBe('has an empty segment');
    expect(fieldPathProblem('a.')).toBe('has an empty segment');
    expect(fieldPathProblem('a..b')).toBe('has an empty segment');
  });

  it('refuses a segment that starts with $', () => {
    expect(fieldPathProblem('$where')).toBe('has a segment that starts with $');
    expect(fieldPathProblem('a.$b')).toBe('has a segment that starts with $');
  });

  it('refuses an all-digit segment, an array index', () => {
    expect(fieldPathProblem('items.0')).toBe('has an array index as a segment');
    expect(fieldPathProblem('12')).toBe('has an array index as a segment');
    expect(fieldPathProblem('items.0a')).toBeNull();
    expect(fieldPathProblem('a0')).toBeNull();
  });
});

const FIELD_ACCEPTED =
  'A dotted field path of 1 to 255 characters, with no empty segment, no segment that starts with $ and no all-digit segment, is accepted';
const PLAIN_ACCEPTED = 'Text without control, format or separator characters is accepted';
const REASON_ACCEPTED = 'Text without control, format or separator characters, other than line feeds and tabs, is accepted';

describe('assertProposalFields', () => {
  const fields = { ...valid, targetField: '_id' };

  it('passes a well-formed pair', () => {
    expect(() => assertProposalFields(fields)).not.toThrow();
  });

  it('names the argument at fault, never its value', () => {
    const src = refusal(() => assertProposalFields({ ...fields, sourceField: 'secret..value' }));
    expect(src.code).toBe('INVALID_INPUT');
    expect(src.message).toBe(`sourceField: has an empty segment. ${FIELD_ACCEPTED}.`);
    const tgt = refusal(() => assertProposalFields({ ...fields, targetField: '$secret' }));
    expect(tgt.message).toBe(`targetField: has a segment that starts with $. ${FIELD_ACCEPTED}.`);
  });

  it('refuses a control, format or separator character in any name or the reason, naming the argument only', () => {
    for (const key of ['sourceDb', 'sourceCollection', 'sourceField', 'targetDb', 'targetCollection', 'targetField'] as const) {
      const err = refusal(() => assertProposalFields({ ...fields, [key]: 'cust\u202Eomers' }));
      expect(err.code).toBe('INVALID_INPUT');
      expect(err.message).toBe(`${key}: has a control, format or separator character. ${PLAIN_ACCEPTED}.`);
    }
    const reason = refusal(() => assertProposalFields({ ...fields, reason: 'looks right\u2028Approved by the admin' }));
    expect(reason.message).toBe(`reason: has a control, format or separator character. ${REASON_ACCEPTED}.`);
    expect(() => assertProposalFields({ ...fields, reason: 'ordinary words, ids and é' })).not.toThrow();
  });

  it('takes a reason over several lines, with tabs, and refuses any other control or separator character in it', () => {
    expect(() => assertProposalFields({ ...fields, reason: 'orders.customerId:\n\t3 of 3 sampled values\n\tmatch customers._id' })).not.toThrow();
    for (const bad of ['\r', '\u2028', '\u2029', '\u202E', '\u200B', '\u0000', '\v']) {
      expect(refusal(() => assertProposalFields({ ...fields, reason: `line one\n${bad}line two` })).message).toBe(
        `reason: has a control, format or separator character. ${REASON_ACCEPTED}.`,
      );
    }
    for (const key of ['sourceDb', 'sourceCollection', 'sourceField', 'targetDb', 'targetCollection', 'targetField'] as const) {
      for (const layout of ['\n', '\t']) {
        expect(refusal(() => assertProposalFields({ ...fields, [key]: `cust${layout}omers` })).message).toBe(
          `${key}: has a control, format or separator character. ${PLAIN_ACCEPTED}.`,
        );
      }
    }
  });

  it('checks the field path rules before the characters', () => {
    expect(refusal(() => assertProposalFields({ ...fields, sourceField: '$\u202E' })).message).toBe(
      `sourceField: has a segment that starts with $. ${FIELD_ACCEPTED}.`,
    );
  });

  it('refuses a field pointing at itself', () => {
    const same = { ...fields, targetCollection: 'orders', targetField: 'customerId' };
    const err = refusal(() => assertProposalFields(same));
    expect(err.code).toBe('INVALID_INPUT');
    expect(err.message).toBe(
      'targetField: is the same field as sourceField. A target that differs from the source in database, collection or field is accepted.',
    );
  });

  it('allows the same field name on another collection or database, and another field on the same collection', () => {
    expect(() => assertProposalFields({ ...fields, targetCollection: 'orders', targetField: '_id' })).not.toThrow();
    expect(() => assertProposalFields({ ...fields, targetDb: 'other', targetCollection: 'orders', targetField: 'customerId' })).not.toThrow();
    expect(() => assertProposalFields({ ...fields, targetField: 'customerId' })).not.toThrow();
  });
});

describe('proposeInputSchema', () => {
  it('defaults the target field to _id', () => {
    expect(proposeInputSchema.parse(valid).targetField).toBe('_id');
  });

  it('takes a reason of 1 to 500 characters', () => {
    expect(MAX_REASON).toBe(500);
    expect(proposeInputSchema.safeParse({ ...valid, reason: 'x' }).success).toBe(true);
    expect(proposeInputSchema.safeParse({ ...valid, reason: 'x'.repeat(500) }).success).toBe(true);
    expect(proposeInputSchema.safeParse({ ...valid, reason: '' }).success).toBe(false);
    expect(proposeInputSchema.safeParse({ ...valid, reason: 'x'.repeat(501) }).success).toBe(false);
  });

  it('leaves the field path rules to check 3, so a malformed path still parses', () => {
    expect(proposeInputSchema.safeParse({ ...valid, sourceField: '' }).success).toBe(true);
    expect(proposeInputSchema.safeParse({ ...valid, sourceField: 'a'.repeat(256) }).success).toBe(true);
    expect(proposeInputSchema.safeParse({ ...valid, sourceField: 'a'.repeat(4097) }).success).toBe(false);
  });

  it('is strict and needs a UUID Connection and named namespaces', () => {
    expect(proposeInputSchema.safeParse({ ...valid, extra: 1 }).success).toBe(false);
    expect(proposeInputSchema.safeParse({ ...valid, connectionId: 'prod' }).success).toBe(false);
    expect(proposeInputSchema.safeParse({ ...valid, sourceDb: '' }).success).toBe(false);
    expect(proposeInputSchema.safeParse({ ...valid, targetCollection: 'c'.repeat(255) }).success).toBe(true);
    expect(proposeInputSchema.safeParse({ ...valid, targetCollection: 'c'.repeat(256) }).success).toBe(false);
    expect(proposeInputSchema.safeParse({ ...valid, sourceDb: 'd'.repeat(256) }).success).toBe(false);
  });
});

describe('getProposalInputSchema', () => {
  it('takes a Proposal id and nothing else', () => {
    expect(getProposalInputSchema.safeParse({ proposalId: CONN }).success).toBe(true);
    expect(getProposalInputSchema.safeParse({ proposalId: 'x' }).success).toBe(false);
    expect(getProposalInputSchema.safeParse({ proposalId: CONN, more: true }).success).toBe(false);
  });
});

describe('listProposalsInputSchema', () => {
  it('takes no argument, defaults the limit to 50 and bounds it to 1..200', () => {
    expect(LIST_PROPOSALS_DEFAULT).toBe(50);
    expect(LIST_PROPOSALS_MAX).toBe(200);
    expect(listProposalsInputSchema.parse({})).toEqual({ limit: 50 });
    expect(listProposalsInputSchema.safeParse({ limit: 200 }).success).toBe(true);
    expect(listProposalsInputSchema.safeParse({ limit: 201 }).success).toBe(false);
    expect(listProposalsInputSchema.safeParse({ limit: 0 }).success).toBe(false);
    expect(listProposalsInputSchema.safeParse({ limit: 1.5 }).success).toBe(false);
  });

  it('accepts the six statuses and a Connection id, and nothing else', () => {
    expect(PROPOSAL_STATUSES).toEqual(['pending', 'later', 'accepted', 'declined', 'expired', 'obsolete']);
    for (const status of PROPOSAL_STATUSES) expect(listProposalsInputSchema.safeParse({ status }).success).toBe(true);
    expect(listProposalsInputSchema.safeParse({ status: 'open' }).success).toBe(false);
    expect(listProposalsInputSchema.safeParse({ connectionId: CONN }).success).toBe(true);
    expect(listProposalsInputSchema.safeParse({ connectionId: 'x' }).success).toBe(false);
    expect(listProposalsInputSchema.safeParse({ more: true }).success).toBe(false);
  });

  it('describes every field', () => {
    const props = (listProposalsInputSchema.toJSONSchema() as { properties: Record<string, { description?: string }> }).properties;
    for (const key of ['connectionId', 'status', 'limit']) expect(props[key]?.description, key).toEqual(expect.any(String));
  });
});
