import { randomUUID } from 'node:crypto';
import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { ObjectId } from 'bson';
import { noteTextProblem, scanNoteValues } from '../../electron/services/noteText';

// Prose around the value, joined by whitespace so the value is its own token and
// a neighbouring word cannot merge into it or break it.
const word = fc.stringMatching(/^[a-z]{1,8}$/);
const prose = fc.array(word, { maxLength: 6 }).map((w) => w.join(' '));
const wrap = (value: string) =>
  fc.tuple(prose, prose).map(([before, after]) => `${before} ${value} ${after}`);

// An address with alphanumeric parts only, so no generated part can contain a
// separator and split the address.
const alnum = fc.stringMatching(/^[a-z0-9]{1,10}$/);
const email = fc
  .tuple(alnum, alnum, fc.stringMatching(/^[a-z]{2,6}$/))
  .map(([local, host, tld]) => `${local}@${host}.${tld}`);

describe('scanNoteValues: a value is always reported, wherever it sits in the text', () => {
  it('reports an email address', () => {
    fc.assert(
      fc.property(email.chain(wrap), (text) => {
        expect(scanNoteValues(text)).toContain('email');
      }),
    );
  });

  // Punctuation that follows or joins addresses in prose, with no whitespace around it.
  const separator = fc.constantFrom(',', ';', ':', '?', '|', '/', '<', '>', '(', ')', '"', '\\', '[', ']');
  const notAnEmail = fc.tuple(alnum, alnum).map(([local, host]) => `${local}@${host}`);

  it('reports an address that follows a candidate that is not one, joined by punctuation alone', () => {
    fc.assert(
      fc.property(fc.tuple(notAnEmail, separator, email), ([first, sep, second]) => {
        expect(scanNoteValues(`${first}${sep}${second}`)).toContain('email');
        expect(scanNoteValues(`${second}${sep}${first}`)).toContain('email');
      }),
    );
  });

  it('does not report a package name and a version', () => {
    const version = fc.stringMatching(/^[0-9]{1,3}(\.[0-9]{1,3}){1,3}$/);
    fc.assert(
      fc.property(fc.tuple(alnum, version).chain(([name, v]) => wrap(`${name}@${v}`)), (text) => {
        expect(scanNoteValues(text)).not.toContain('email');
      }),
    );
  });

  it('reports an ObjectId from bson', () => {
    fc.assert(
      fc.property(fc.constant(null).chain(() => wrap(new ObjectId().toHexString())), (text) => {
        expect(scanNoteValues(text)).toContain('objectId');
      }),
    );
  });

  it('reports a UUID', () => {
    fc.assert(
      fc.property(fc.constant(null).chain(() => wrap(randomUUID())), (text) => {
        expect(scanNoteValues(text)).toContain('uuid');
      }),
    );
  });

  it('reports 9 or more digits in a row', () => {
    fc.assert(
      fc.property(fc.stringMatching(/^[0-9]{9,20}$/).chain(wrap), (text) => {
        expect(scanNoteValues(text)).toContain('digits');
      }),
    );
  });
});

describe('scanNoteValues: prose made of short lower-case words reports nothing', () => {
  it('finds no value', () => {
    fc.assert(
      fc.property(prose, (text) => {
        expect(scanNoteValues(text)).toEqual([]);
      }),
    );
  });
});

describe('scanNoteValues: always a deduplicated subset in the fixed order', () => {
  it('holds for any text', () => {
    const order = ['email', 'objectId', 'uuid', 'digits'];
    fc.assert(
      fc.property(fc.string({ maxLength: 200 }), (text) => {
        const kinds = scanNoteValues(text);
        expect(new Set(kinds).size).toBe(kinds.length);
        expect(kinds.map((k) => order.indexOf(k))).toEqual(
          kinds.map((k) => order.indexOf(k)).sort((a, b) => a - b),
        );
        expect(kinds.every((k) => order.includes(k))).toBe(true);
      }),
    );
  });
});

describe('scanNoteValues: linear time on adversarial input', () => {
  // A quadratic scan on these takes seconds; a linear one a few milliseconds. The bound is generous for a loaded CI runner.
  const BOUND_MS = 200;

  it.each([
    ['repeated "a@"', 'a@'.repeat(50_000)],
    ['dots only', '.'.repeat(100_000)],
    ['eight zeros and a space, repeated', `${'0'.repeat(8)} `.repeat(20_000)],
    ['23 hex digits and a space, repeated', `${'a'.repeat(23)} `.repeat(10_000)],
    ['a long hex run', 'a'.repeat(200_000)],
    ['hex groups cut by a dash', `${'a'.repeat(7)}-`.repeat(30_000)],
    ['@ and dots, many tokens', 'a@b. '.repeat(30_000)],
    ['wrapper characters only', '<('.repeat(50_000)],
  ])('%s', (_name, text) => {
    const start = performance.now();
    scanNoteValues(text);
    expect(performance.now() - start).toBeLessThan(BOUND_MS);
  });
});

describe('noteTextProblem', () => {
  it('accepts any printable text of 1 to 500 characters and refuses one more', () => {
    fc.assert(
      fc.property(fc.stringMatching(/^[A-Za-z0-9 ]{1,500}$/), (text) => {
        fc.pre(text.trim().length > 0);
        expect(noteTextProblem(text)).toBeNull();
        expect(noteTextProblem(`${text.trim()}${'x'.repeat(501)}`)).not.toBeNull();
      }),
    );
  });
});
