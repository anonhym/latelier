import { describe, expect, it } from 'vitest';
import { AgentToolError } from '../../electron/agent/errorMap';
import { assertNoValues, checkNotes, MAX_NOTES_PER_CALL, submitNotesInputSchema, type SubmitNotesInput } from '../../electron/agent/noteSubmitInput';

const CONN = '9b2f5c0e-8c1d-4b8e-9a39-1c3f9d2e7a10';
const input = (over: Partial<SubmitNotesInput> = {}): SubmitNotesInput => ({
  connectionId: CONN,
  database: 'shop',
  collection: 'orders',
  notes: [{ field: 'status', text: 'Where the order is.' }],
  ...over,
});
const dbOnly = (over: Partial<SubmitNotesInput> = {}): SubmitNotesInput => {
  const rest = input(over);
  delete rest.collection;
  return rest;
};

function refusal(run: () => unknown): AgentToolError {
  try {
    run();
  } catch (err) {
    if (err instanceof AgentToolError) return err;
    throw err;
  }
  throw new Error('expected a refusal');
}

/** Checks 3 then 4, as the tool runs them. */
function scan(i: SubmitNotesInput): void {
  assertNoValues({ database: i.database, collection: i.collection ?? '' }, checkNotes(i));
}

describe('submit_notes input', () => {
  describe('the schema, shape only', () => {
    it('takes 1 to 50 Notes and refuses an extra key anywhere', () => {
      expect(MAX_NOTES_PER_CALL).toBe(50);
      expect(submitNotesInputSchema.safeParse(input()).success).toBe(true);
      expect(submitNotesInputSchema.safeParse(input({ notes: [] })).success).toBe(false);
      const fifty = Array.from({ length: 50 }, (_, i) => ({ field: `f${i}`, text: 'x' }));
      expect(submitNotesInputSchema.safeParse(input({ notes: fifty })).success).toBe(true);
      expect(submitNotesInputSchema.safeParse(input({ notes: [...fifty, { text: 'x' }] })).success).toBe(false);
      expect(submitNotesInputSchema.safeParse({ ...input(), author: 'me' }).success).toBe(false);
      expect(submitNotesInputSchema.safeParse(input({ notes: [{ text: 'x', reviewed: true } as never] })).success).toBe(false);
    });

    it('bounds every string before check 3 looks at it', () => {
      expect(submitNotesInputSchema.safeParse(input({ database: '' })).success).toBe(false);
      expect(submitNotesInputSchema.safeParse(input({ database: 'd'.repeat(257) })).success).toBe(false);
      expect(submitNotesInputSchema.safeParse(input({ database: 'd'.repeat(256) })).success).toBe(true);
      expect(submitNotesInputSchema.safeParse(input({ collection: '' })).success).toBe(false);
      expect(submitNotesInputSchema.safeParse(input({ collection: 'c'.repeat(257) })).success).toBe(false);
      expect(submitNotesInputSchema.safeParse(input({ notes: [{ text: 'x'.repeat(4097) }] })).success).toBe(false);
      expect(submitNotesInputSchema.safeParse(input({ notes: [{ field: 'f'.repeat(4097), text: 'x' }] })).success).toBe(false);
      expect(submitNotesInputSchema.safeParse(input({ notes: [{ field: 'f'.repeat(4096), text: 'x'.repeat(4096) }] })).success).toBe(true);
    });

    it('describes every argument an Agent fills in', () => {
      const json = submitNotesInputSchema.toJSONSchema() as { properties: Record<string, { description?: string; items?: { properties: Record<string, { description?: string }> } }> };
      for (const key of ['connectionId', 'database', 'collection', 'notes']) expect(json.properties[key]!.description, key).toMatch(/\w{4}/);
      for (const key of ['field', 'text']) expect(json.properties.notes!.items!.properties[key]!.description, key).toMatch(/\w{4}/);
    });
  });

  describe('check 3, the rules of X31 §3', () => {
    it('trims each text and gives the collection or database Note an empty field', () => {
      expect(checkNotes(input({ notes: [{ text: '  Orders placed online. ' }, { field: 'a.b', text: 'B.\n' }] }))).toEqual([
        { index: 0, field: '', text: 'Orders placed online.' },
        { index: 1, field: 'a.b', text: 'B.' },
      ]);
      expect(checkNotes(dbOnly({ notes: [{ text: 'The shop.' }] }))).toEqual([{ index: 0, field: '', text: 'The shop.' }]);
    });

    it('refuses the database first, then the collection, naming the argument and never the value', () => {
      const db = refusal(() => checkNotes(input({ database: 'bad\u0007db', collection: 'bad\u0007coll' })));
      expect(db.code).toBe('INVALID_INPUT');
      expect(db.message).toMatch(/^database: /);
      expect(db.message).not.toContain('bad');
      const coll = refusal(() => checkNotes(input({ collection: 'bad\u0007coll' })));
      expect(coll.code).toBe('INVALID_INPUT');
      expect(coll.message).toMatch(/^collection: /);
      expect(coll.message).not.toContain('bad');
    });

    it('says in each refusal what is accepted', () => {
      expect(refusal(() => checkNotes(input({ collection: 'a\u0007b' }))).message).toBe(
        'collection: a collection name holds a control, format or separator character. A name of 1 to 255 characters without control, format or separator characters is accepted.',
      );
      expect(refusal(() => checkNotes(input({ notes: [{ field: 'a..b', text: 'x' }] }))).message).toBe(
        'notes[0].field: a field path has an empty segment. A dotted field path of 1 to 255 characters, with a collection, no empty segment, no segment that starts with $, no all-digit segment and no control, format or separator character, is accepted.',
      );
      expect(refusal(() => checkNotes(input({ notes: [{ text: ' ' }] }))).message).toBe(
        'notes[0].text: a note takes 1 to 500 characters. Plain text of 1 to 500 characters after trimming, without control, format or separator characters other than line feeds and tabs, is accepted.',
      );
      expect(refusal(() => checkNotes(input({ notes: [{ text: 'x' }, { text: 'y' }] }))).message).toBe(
        'notes[1]: names the same target as an earlier note. Each field, and the collection or database itself, is accepted once per call.',
      );
    });

    it('refuses an empty field path rather than reading it as the collection Note', () => {
      expect(refusal(() => checkNotes(input({ notes: [{ field: '', text: 'x' }] }))).message).toMatch(/^notes\[0\]\.field: is empty\./);
    });

    it('refuses a field path X31 §3 refuses, and a field with no collection', () => {
      for (const field of ['a..b', '$where', 'items.0', 'a\u200bb']) {
        expect(refusal(() => checkNotes(input({ notes: [{ text: 'ok' }, { field, text: 'x' }] }))).message, field).toMatch(/^notes\[1\]\.field: /);
      }
      expect(refusal(() => checkNotes(dbOnly())).message).toMatch(/^notes\[0\]\.field: a field note needs a collection\./);
    });

    it('refuses an empty, overlong or unsafe text, by item', () => {
      for (const text of ['   ', 'x'.repeat(501), 'a\u202eb']) {
        expect(refusal(() => checkNotes(input({ notes: [{ field: 'a', text: 'ok' }, { field: 'b', text }] }))).message).toMatch(/^notes\[1\]\.text: /);
      }
      expect(checkNotes(input({ notes: [{ text: 'x'.repeat(500) }, { field: 'b', text: 'line one\n\tline two' }] }))).toHaveLength(2);
    });

    it('refuses a second item on the same target, the collection Note included', () => {
      expect(refusal(() => checkNotes(input({ notes: [{ field: 'a', text: 'x' }, { field: 'a', text: 'y' }] }))).message).toMatch(
        /^notes\[1\]: names the same target as an earlier note\./,
      );
      expect(refusal(() => checkNotes(input({ notes: [{ text: 'x' }, { field: 'a', text: 'y' }, { text: 'z' }] }))).message).toMatch(/^notes\[2\]: /);
    });

    it('checks each item target, then text, then repeat, and stops at the first bad item', () => {
      expect(refusal(() => checkNotes(input({ notes: [{ field: '$x', text: '' }] }))).message).toMatch(/^notes\[0\]\.field: /);
      expect(refusal(() => checkNotes(input({ notes: [{ field: 'a', text: 'x' }, { field: 'a', text: '' }] }))).message).toMatch(/^notes\[1\]\.text: /);
      expect(refusal(() => checkNotes(input({ notes: [{ field: 'a', text: '' }, { field: '$b', text: 'x' }] }))).message).toMatch(/^notes\[0\]\.text: /);
    });
  });

  describe('check 4, the value scan over every submitted text', () => {
    const EMAIL = 'ann@example.com';
    // Neither holds a run of 9 digits, so each is found as its own kind only.
    const OID = '507f1f77bcf86cd7a9439b11';
    const UUID = '123e4567-e89b-12d3-a456-4266a417b000';
    const DIGITS = '123456789';

    it('passes Notes that describe data, on names and paths that hold none', () => {
      expect(() => scan(input({ notes: [{ field: 'customer.id', text: 'One of placed, paid or shipped; set by the payment service.' }] }))).not.toThrow();
      expect(() => scan(dbOnly({ notes: [{ text: 'The shop.' }] }))).not.toThrow();
    });

    it('names every text that holds a value and the kinds, never the value', () => {
      const err = refusal(() =>
        scan(
          input({
            notes: [
              { text: `Owned by ${EMAIL}.` },
              { field: 'ok', text: 'Fine.' },
              { field: 'ref', text: `Points at ${OID} or ${UUID}.` },
              { field: 'phone', text: `Like ${DIGITS}.` },
            ],
          }),
        ),
      );
      expect(err.code).toBe('NOTE_HAS_VALUE');
      expect(err.message).toBe(
        'These Notes hold what looks like a value copied from the data: notes[0].text: an email address; notes[2].text: an ObjectId and a UUID; notes[3].text: a long number. Notes, and the names and field paths they sit on, describe data and must not contain it. Nothing was saved or proposed.',
      );
      for (const value of [EMAIL, OID, UUID, DIGITS]) expect(err.message).not.toContain(value);
    });

    it('scans the field path, which X31 §3 accepts but which is shown and read back like the Note', () => {
      for (const [field, kind] of [[`x.${EMAIL}`, 'an email address'], [`k${OID}`, 'an ObjectId'], [`card${DIGITS}`, 'a long number']] as const) {
        expect(checkNotes(input({ notes: [{ field, text: 'ok' }] }))).toHaveLength(1);
        const err = refusal(() => scan(input({ notes: [{ field: 'ok', text: 'Fine.' }, { field, text: 'Fine.' }] })));
        expect(err.code, field).toBe('NOTE_HAS_VALUE');
        expect(err.message, field).toContain(`: notes[1].field: ${kind}. `);
        expect(err.message, field).not.toContain(field);
      }
    });

    it('scans the collection name', () => {
      const collection = `audit_${DIGITS}`;
      const err = refusal(() => scan(input({ collection })));
      expect(err.code).toBe('NOTE_HAS_VALUE');
      expect(err.message).toContain(': collection: a long number. ');
      expect(err.message).not.toContain(collection);
    });

    it('scans the database name, a database Note included', () => {
      const database = `tenant_${UUID}`;
      const err = refusal(() => scan(dbOnly({ database, notes: [{ text: 'The tenant.' }] })));
      expect(err.code).toBe('NOTE_HAS_VALUE');
      expect(err.message).toContain(': database: a UUID. ');
      expect(err.message).not.toContain(UUID);
    });

    it('finds a value cut across the names, joined as the dotted path they make', () => {
      const names = refusal(() => scan(input({ database: 'ann@example', collection: 'com', notes: [{ text: 'Fine.' }] })));
      expect(names.message).toBe(
        'These Notes hold what looks like a value copied from the data: database + collection: an email address. Notes, and the names and field paths they sit on, describe data and must not contain it. Nothing was saved or proposed.',
      );
      const path = refusal(() => scan(input({ collection: 'ann@example', notes: [{ field: 'com', text: 'Fine.' }] })));
      expect(path.message).toContain(': database + collection + notes[0].field: an email address. ');
      for (const err of [names, path]) expect(err.message).not.toContain('ann@example');
    });

    it('joins the bare names for the note on the Collection and the dotted path for a field note', () => {
      const err = refusal(() => scan(input({ database: 'ann@example', collection: 'com', notes: [{ text: 'One.' }, { field: 'status', text: 'Two.' }] })));
      expect(err.message).toBe(
        'These Notes hold what looks like a value copied from the data: database + collection: an email address; database + collection + notes[1].field: an email address. Notes, and the names and field paths they sit on, describe data and must not contain it. Nothing was saved or proposed.',
      );
    });

    it('finds a value cut between a field path and its text, run together with no space', () => {
      const email = refusal(() => scan(input({ notes: [{ field: 'owner.ann@example', text: '.com is who to ask.' }] })));
      expect(email.message).toContain(': notes[0].field + notes[0].text: an email address. ');
      const digits = refusal(() => scan(input({ notes: [{ field: 'card1234', text: '56789 is the test card.' }] })));
      expect(digits.message).toContain(': notes[0].field + notes[0].text: a long number. ');
      expect(digits.message).not.toContain('1234');
    });

    it('reports a join only for the kinds none of its pieces already showed', () => {
      const err = refusal(() => scan(input({ notes: [{ field: `x.${EMAIL}`, text: 'Fine.' }, { field: 'ok', text: `call ${DIGITS}` }] })));
      expect(err.message).toContain(': notes[0].field: an email address; notes[1].text: a long number. ');
      expect(err.message).not.toContain(' + ');
    });

    it('joins nothing for a lone piece: a Database Note has no collection to join', () => {
      expect(() => scan(dbOnly({ database: 'ann@example', notes: [{ text: 'com' }] }))).not.toThrow();
    });

    it('lists the database, the collection, then each item field and text, in that order', () => {
      const err = refusal(() =>
        scan(input({ database: `d${DIGITS}`, collection: `c${DIGITS}`, notes: [{ field: `f${DIGITS}`, text: `t ${DIGITS}` }, { text: EMAIL }] })),
      );
      expect(err.message).toContain(
        ': database: a long number; collection: a long number; notes[0].field: a long number; notes[0].text: a long number; notes[1].text: an email address. ',
      );
    });
  });
});
