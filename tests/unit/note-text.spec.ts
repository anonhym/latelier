import { describe, it, expect } from 'vitest';
import {
  MAX_NOTE_CHARS,
  noteTargetProblem,
  noteTextProblem,
  normalizeNoteText,
  scanNoteValues,
} from '../../electron/services/noteText';

describe('MAX_NOTE_CHARS', () => {
  it('is 500, the editor counter and the service agree', () => {
    expect(MAX_NOTE_CHARS).toBe(500);
  });
});

describe('normalizeNoteText', () => {
  it('trims both ends and keeps the inside', () => {
    expect(normalizeNoteText('  \n a  b \t')).toBe('a  b');
  });
});

describe('noteTextProblem: length', () => {
  it('refuses an empty note and one that is blank after trimming', () => {
    expect(noteTextProblem('')).toMatch(/1 to 500 characters/);
    expect(noteTextProblem(' \n\t ')).toMatch(/1 to 500 characters/);
  });

  it('accepts 1 and 500 characters and refuses 501, counting after the trim', () => {
    expect(noteTextProblem('a')).toBeNull();
    expect(noteTextProblem('a'.repeat(500))).toBeNull();
    expect(noteTextProblem('a'.repeat(501))).toMatch(/1 to 500 characters/);
    expect(noteTextProblem(`  ${'a'.repeat(500)}  `)).toBeNull();
  });

  it('counts by code point, so an emoji is one character', () => {
    expect(noteTextProblem('😀'.repeat(500))).toBeNull();
    expect(noteTextProblem('😀'.repeat(501))).toMatch(/1 to 500 characters/);
  });
});

describe('noteTextProblem: characters', () => {
  it('trims a trailing separator instead of refusing it, since the saved text is the trimmed text', () => {
    expect(noteTextProblem('text\r')).toBeNull();
    expect(noteTextProblem('\u2028text\u2029')).toBeNull();
  });

  it('allows a line feed and a tab inside the text', () => {
    expect(noteTextProblem('first line\n\tsecond line')).toBeNull();
  });

  it.each([
    ['carriage return', '\r'],
    ['zero-width space', '\u200B'],
    ['right-to-left override', '\u202E'],
    ['line separator', '\u2028'],
    ['paragraph separator', '\u2029'],
    ['bell', '\u0007'],
    ['NUL', '\u0000'],
  ])('refuses %s in the middle of the text', (_name, ch) => {
    expect(noteTextProblem(`before${ch}after`)).toMatch(/control, format or separator character/);
  });
});

describe('scanNoteValues: each kind is found', () => {
  it('finds an email address', () => {
    expect(scanNoteValues('ask jane.doe@example.com first')).toEqual(['email']);
  });

  it('finds an email wrapped or followed by punctuation', () => {
    expect(scanNoteValues('<a@b.co>')).toEqual(['email']);
    expect(scanNoteValues('contact (a@b.co), then wait')).toEqual(['email']);
    expect(scanNoteValues('mail me at a@b.co.')).toEqual(['email']);
    expect(scanNoteValues('"a@b.co"')).toEqual(['email']);
    expect(scanNoteValues('[a@b.co];')).toEqual(['email']);
    expect(scanNoteValues('{a@b.co}:')).toEqual(['email']);
  });

  it.each([
    ['joined by a comma', 'a@b.com,c@d.com'],
    ['joined by a semicolon', 'a@b.com;c@d.com'],
    ['after a label and a colon', 'to:a@b.com;c@d.com'],
    ['joined by a question mark', 'a@b.com?x@y.org'],
    ['joined by a pipe', 'a@b.com|c@d.com'],
    ['joined by a slash', 'a@b.com/c@d.com'],
    ['after a mailto prefix', 'mailto:a@b.com'],
    ['inside a url query', 'https://x.org/?u=a@b.com&v=1'],
    ['behind an unquoted apostrophe name', "o'brien@b.com"],
    ['behind an emoji', 'mail\u{1F4E7}a@b.com'],
  ])('finds an email %s', (_name, text) => {
    expect(scanNoteValues(text)).toEqual(['email']);
  });

  it('finds the second address when the first candidate is not one', () => {
    expect(scanNoteValues('ping@here,a@b.com')).toEqual(['email']);
    expect(scanNoteValues('a@b.com,ping@here')).toEqual(['email']);
  });

  it('finds an email with a non-ASCII letter in the domain label', () => {
    expect(scanNoteValues('a@b.\u00e9t\u00e9')).toEqual(['email']);
  });

  it('finds an email split across lines and tabs from other words', () => {
    expect(scanNoteValues('line one\na@b.co\tline')).toEqual(['email']);
  });

  it('finds an ObjectId of 24 hex characters and a longer hex run', () => {
    expect(scanNoteValues('id a1b2c3d4e5f6a7b8c9d0e1f2 here')).toEqual(['objectId']);
    expect(scanNoteValues('AAAAAAAAAAAAAAAAAAAAAAAA')).toEqual(['objectId']);
    expect(scanNoteValues('a'.repeat(40))).toEqual(['objectId']);
  });

  it('finds a UUID in either case', () => {
    expect(scanNoteValues('id abcdef12-3456-7890-abcd-ef12ab34cd56.')).toEqual(['uuid']);
    expect(scanNoteValues('ABCDEF12-3456-7890-ABCD-EF12AB34CD56')).toEqual(['uuid']);
  });

  it('finds 9 digits in a row', () => {
    expect(scanNoteValues('phone 123456789')).toEqual(['digits']);
    expect(scanNoteValues('call 5551234567 now')).toEqual(['digits']);
  });

  it('reports each kind once, in the fixed order email, objectId, uuid, digits', () => {
    const text = '123456789 and abcdef12-3456-7890-abcd-ef12ab34cd56 and a1b2c3d4e5f6a7b8c9d0e1f2 and a@b.co a@b.co';
    expect(scanNoteValues(text)).toEqual(['email', 'objectId', 'uuid', 'digits']);
  });
});

describe('scanNoteValues: look-alike and invisible characters do not hide a value', () => {
  // Each probe is written with escapes, so the test file shows which code point it uses.
  it.each([
    ['fullwidth digits', '\uFF14\uFF11\uFF11\uFF11\uFF11\uFF11\uFF11\uFF11\uFF11', ['digits']],
    ['a fullwidth @', 'ann\uFF20example.com', ['email']],
    ['a small commercial at', 'ann\uFE6Bexample.com', ['email']],
    ['a one-dot leader as the dot', 'ann@example\u2024com', ['email']],
    ['an ideographic full stop as the dot', 'ann@example\u3002com', ['email']],
    ['a halfwidth ideographic full stop as the dot', 'ann@example\uFF61com', ['email']],
    ['Arabic-Indic digits', '\u0664\u0661\u0661\u0661\u0661\u0661\u0661\u0661\u0661', ['digits']],
    ['Devanagari digits', '\u0967\u0968\u0969\u096A\u096B\u096C\u096D\u096E\u096F', ['digits']],
    ['combining marks between digits', '1\u03012\u03013\u03014\u03015\u03016\u03017\u03018\u03019', ['digits']],
    ['a combining grapheme joiner between digits', '1234\u034F56789', ['digits']],
    ['a Hangul filler between digits', '1234\u316456789', ['digits']],
    ['a halfwidth Hangul filler between digits', '1234\uFFA056789', ['digits']],
    ['a Hangul choseong filler between digits', '1234\u115F56789', ['digits']],
    ['a Braille blank between digits', '1234\u280056789', ['digits']],
    ['a zero-width space between digits', '1234\u200B56789', ['digits']],
    ['a soft hyphen between digits', '1234\u00AD56789', ['digits']],
    ['a word joiner inside an address', 'ann\u2060@example.com', ['email']],
    ['an ObjectId in fullwidth', Array.from('64b7f2a1c3e9d84f1a2b3c4d', (c) => String.fromCodePoint(c.codePointAt(0)! + 0xfee0)).join(''), ['objectId']],
    ['an ObjectId with Arabic-Indic digits', '\u0666\u0664b7f2a1c3e9d84f1a2b3c4d', ['objectId']],
    ['a UUID with a zero-width space', 'abcdef12-3456-7890-abcd-\u200Bef12ab34cd56', ['uuid']],
  ])('%s', (_name, text, kinds) => {
    expect(scanNoteValues(text)).toEqual(kinds);
  });

  it('still passes prose in other scripts and short numbers in other digits', () => {
    expect(scanNoteValues('Le statut de la commande : expédiée, payée ou annulée.')).toEqual([]);
    expect(scanNoteValues('\u0661\u0662\u0663\u0664\u0665\u0666\u0667\u0668 items')).toEqual([]);
    expect(scanNoteValues('upgrade react\uFF2018.2')).toEqual([]);
  });
});

describe('scanNoteValues: near misses pass', () => {
  it.each([
    ['a 23-character hex run', 'a'.repeat(23)],
    ['8 digits', 'order 12345678'],
    ['a date', 'created 2024-01-02'],
    ['an enum code', '"P" means pending, "S" means shipped'],
    ['a word with @ and no dot', 'ping team@here'],
    ['an email whose only dot ends it', 'a@b.'],
    ['an email whose domain starts with the dot', 'a@.b'],
    ['an @ with nothing before it', '@b.co'],
    ['two @ signs', 'a@b@c.co'],
    ['a 23-character hex run broken by a space', `${'a'.repeat(12)} ${'a'.repeat(12)}`],
    ['digits broken by a dash', '1234-5678-9'],
    ['a UUID with a segment too short', 'abcdef12-3456-7890-abcd-ef12ab34cd5'],
    ['a UUID whose first segment is 7 characters', 'abcdef1-3456-7890-abcd-ef12ab34cd56'],
    ['a package and version', 'upgrade react@18.2'],
    ['a package and a three-part version', 'pin lodash@4.17.21 for now'],
    ['a version with a trailing sentence dot', 'we run node@22.1.'],
    ['an address whose last label is a number', 'a@b.123'],
    ['an @ with only a wrapper before it', '(@b.co)'],
    ['an address cut short by the closing parenthesis', '(a@b.)'],
    ['an address whose only dot ends it, quoted', '"a@b."'],
    ['an address whose domain starts with a dot, in angle brackets', '<a@.b>'],
    ['plain prose', 'The status of an order: shipped, paid or cancelled.'],
  ])('%s', (_name, text) => {
    expect(scanNoteValues(text)).toEqual([]);
  });
});

describe('scanNoteValues: what the scan does not try to find', () => {
  // A card number or a social security number with its separators has no run of
  // 9 digits, so it passes. X31 section 3 states this limit.
  it.each([
    ['a grouped card number', '4111 1111 1111 1111'],
    ['a dashed card number', '4111-1111-1111-1111'],
    ['a social security number', '123-45-6789'],
  ])('%s passes', (_name, text) => {
    expect(scanNoteValues(text)).toEqual([]);
  });
});

describe('noteTargetProblem', () => {
  it('accepts a Database, a Collection and a field path', () => {
    expect(noteTargetProblem({ dbName: 'shop' })).toBeNull();
    expect(noteTargetProblem({ dbName: 'shop', collection: 'orders' })).toBeNull();
    expect(noteTargetProblem({ dbName: 'shop', collection: 'orders', field: 'items.sku' })).toBeNull();
  });

  it('treats an empty collection or field as absent, as storage does', () => {
    expect(noteTargetProblem({ dbName: 'shop', collection: '', field: '' })).toBeNull();
    expect(noteTargetProblem({ dbName: 'shop', collection: 'orders', field: '' })).toBeNull();
  });

  it('needs a collection for a field', () => {
    expect(noteTargetProblem({ dbName: 'shop', field: 'sku' })).toMatch(/needs a collection/);
    expect(noteTargetProblem({ dbName: 'shop', collection: '', field: 'sku' })).toMatch(/needs a collection/);
  });

  it('accepts a one-character name', () => {
    expect(noteTargetProblem({ dbName: 'd', collection: 'c', field: 'f' })).toBeNull();
  });

  it('refuses an empty or over-long database name and accepts 255 characters', () => {
    expect(noteTargetProblem({ dbName: '' })).toMatch(/database name takes 1 to 255/);
    expect(noteTargetProblem({ dbName: 'd'.repeat(256) })).toMatch(/database name takes 1 to 255/);
    expect(noteTargetProblem({ dbName: 'd'.repeat(255) })).toBeNull();
  });

  it('refuses an over-long collection name and accepts 255 characters', () => {
    expect(noteTargetProblem({ dbName: 'shop', collection: 'c'.repeat(256) })).toMatch(/collection name takes 1 to 255/);
    expect(noteTargetProblem({ dbName: 'shop', collection: 'c'.repeat(255) })).toBeNull();
  });

  it('refuses a name with an unsafe character, in each position', () => {
    expect(noteTargetProblem({ dbName: 'sh\u202Eop' })).toMatch(/database name holds a control/);
    expect(noteTargetProblem({ dbName: 'shop', collection: 'or\u0000ders' })).toMatch(/collection name holds a control/);
    expect(noteTargetProblem({ dbName: 'shop', collection: 'orders', field: 'a\nb' })).toMatch(/field path holds a control/);
  });

  it('refuses a field path with an empty, $-leading or array-index segment', () => {
    const t = { dbName: 'shop', collection: 'orders' };
    expect(noteTargetProblem({ ...t, field: 'a..b' })).toMatch(/empty segment/);
    expect(noteTargetProblem({ ...t, field: '.a' })).toMatch(/empty segment/);
    expect(noteTargetProblem({ ...t, field: 'a.' })).toMatch(/empty segment/);
    expect(noteTargetProblem({ ...t, field: 'a.$set' })).toMatch(/starts with \$/);
    expect(noteTargetProblem({ ...t, field: '$a' })).toMatch(/starts with \$/);
    expect(noteTargetProblem({ ...t, field: 'items.0.sku' })).toMatch(/array index/);
    expect(noteTargetProblem({ ...t, field: '12' })).toMatch(/array index/);
  });

  it('accepts a segment that merely contains digits or a dollar sign, and bounds the path at 255', () => {
    const t = { dbName: 'shop', collection: 'orders' };
    expect(noteTargetProblem({ ...t, field: 'a1.b2' })).toBeNull();
    expect(noteTargetProblem({ ...t, field: 'a$b' })).toBeNull();
    expect(noteTargetProblem({ ...t, field: '1a' })).toBeNull();
    expect(noteTargetProblem({ ...t, field: 'items.2x.sku' })).toBeNull();
    expect(noteTargetProblem({ ...t, field: 'f'.repeat(255) })).toBeNull();
    expect(noteTargetProblem({ ...t, field: 'f'.repeat(256) })).toMatch(/field path takes 1 to 255/);
  });

  it('never repeats the offending name', () => {
    const secret = 'Zq9-secret-name';
    expect(noteTargetProblem({ dbName: 'shop', collection: 'orders', field: `${secret}..x` })).not.toContain(secret);
    expect(noteTargetProblem({ dbName: `${secret}\u0000` })).not.toContain(secret);
  });
});
