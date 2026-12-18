import { NOTE_MAX_CHARS } from '@shared/defaults';
import type { NoteValueKind } from '@shared/types';
import { hasUnsafeChars } from '../agent/safeText.ts';

/**
 * What a Note may hold (X31 §3), for every writer: the user's editor, an
 * Agent, a Family Export being applied. Pure, so one place says what a Note
 * is and every caller refuses the same text.
 */

export const MAX_NOTE_CHARS = NOTE_MAX_CHARS;

/** The longest database, collection or field path a Note target names. */
export const MAX_TARGET_NAME = 255;

/** A Note is plain text over lines: a line feed and a tab are its only control characters. */
const LAYOUT = /[\n\t]/g;

/** A path segment that is all digits is an array index, which names no field. */
const ALL_DIGITS = /^\d+$/;

/**
 * What separates one email candidate from the next: anything that is not a
 * letter, a digit or one of `. _ % + - @`. Whitespace, brackets, quotes and
 * the `, ; : ?` that follow an address in prose all end a candidate, so
 * `a@b.com,c@d.com` is two. One class under one quantifier: linear.
 */
const EMAIL_SEPARATORS = /[^\p{L}\p{M}\p{N}._%+@-]+/u;
const LETTER = /\p{L}/u;

const OBJECT_ID_RUN = /[0-9a-f]{24}/i;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
/** Nine digits of any script in a row: Arabic-Indic or Devanagari digits spell a number as well as ASCII ones. */
const DIGIT_RUN = /\p{Nd}{9}/u;
const ANY_DIGIT = /\p{Nd}/gu;

/**
 * What renders as nothing, or as a blank that is not whitespace: format
 * characters (zero-width spaces and joiners, bidi controls, the soft hyphen),
 * the Hangul fillers and the Braille blank. Removed before the scan, so none
 * of them can split a value into pieces that each pass.
 */
const INVISIBLE = /[\p{Cf}\u115F\u1160\u3164\uFFA0\u2800]/gu;
/** Combining marks, which can sit between two digits without showing a gap. */
const MARKS = /\p{M}/gu;
/** The ideographic full stop reads as a dot in an address; NFKC leaves it as it is. */
const IDEOGRAPHIC_STOP = /\u3002/gu;

/**
 * The text as the scan reads it: compatibility forms folded (NFKC turns a
 * fullwidth digit or `＠` and the one-dot leader `․` into their ASCII
 * selves), then invisible characters and combining marks removed. Each step
 * is one pass with one character class: linear.
 */
function scanView(text: string): string {
  return text.normalize('NFKC').replace(INVISIBLE, '').replace(MARKS, '').replace(IDEOGRAPHIC_STOP, '.');
}

export function normalizeNoteText(raw: string): string {
  return raw.trim();
}

/** Why `text` cannot be a Note, or null when it can. Never quotes the text. */
export function noteTextProblem(text: string): string | null {
  const trimmed = normalizeNoteText(text);
  // Code points, so an emoji counts as one character, as the editor's counter shows it.
  const length = Array.from(trimmed).length;
  if (length < 1 || length > MAX_NOTE_CHARS) return `a note takes 1 to ${MAX_NOTE_CHARS} characters`;
  if (hasUnsafeChars(trimmed.replace(LAYOUT, ''))) return 'a note holds a control, format or separator character';
  return null;
}

/**
 * One candidate with exactly one `@`, something before it and, after it, a
 * dotted domain whose last label has a letter: `react@18.2` is a version, not
 * an address. Trailing dots are sentence punctuation. Hand-written because a
 * single email pattern with two adjacent open-ended classes backtracks.
 */
function looksLikeEmail(token: string): boolean {
  const at = token.indexOf('@');
  if (at < 1 || at !== token.lastIndexOf('@')) return false;
  let end = token.length;
  // The `@` at `at` stops the loop: no bound is needed.
  while (token.charAt(end - 1) === '.') end -= 1;
  const domain = token.slice(at + 1, end);
  if (domain.indexOf('.', 1) === -1) return false;
  return LETTER.test(domain.slice(domain.lastIndexOf('.') + 1));
}

/**
 * The kinds of value the text appears to hold, each once, in the fixed order
 * email, objectId, uuid, digits. An ObjectId is any run of 24 or more hex
 * digits, which also catches longer hashes: the safer side of a filter. Every
 * pattern is linear. Enum values and codes pass: the scan does not try to
 * tell a value from a word. It reads `scanView(text)`, so look-alike and
 * invisible characters do not hide a value; for the hex patterns a digit of
 * any script counts as one.
 */
export function scanNoteValues(text: string): NoteValueKind[] {
  const view = scanView(text);
  const hex = view.replace(ANY_DIGIT, '0');
  const kinds: NoteValueKind[] = [];
  if (view.split(EMAIL_SEPARATORS).some(looksLikeEmail)) kinds.push('email');
  if (OBJECT_ID_RUN.test(hex)) kinds.push('objectId');
  if (UUID.test(hex)) kinds.push('uuid');
  if (DIGIT_RUN.test(view)) kinds.push('digits');
  return kinds;
}

function nameProblem(what: string, value: string): string | null {
  if (value.length < 1 || value.length > MAX_TARGET_NAME) return `${what} takes 1 to ${MAX_TARGET_NAME} characters`;
  if (hasUnsafeChars(value)) return `${what} holds a control, format or separator character`;
  return null;
}

/**
 * The same rules as an Agent's field path in a Proposal (X28 §4.1), held here
 * so this module does not import that one: it reads a constant from the Family
 * Export format at load, and the format imports this module.
 */
function fieldProblem(path: string): string | null {
  const named = nameProblem('a field path', path);
  if (named !== null) return named;
  for (const segment of path.split('.')) {
    if (segment === '') return 'a field path has an empty segment';
    if (segment.startsWith('$')) return 'a field path has a segment that starts with $';
    if (ALL_DIGITS.test(segment)) return 'a field path has an array index as a segment';
  }
  return null;
}

/**
 * Why a Note cannot sit on this target, or null when it can: a Database when
 * the collection and field are absent, a Collection when only the field is,
 * otherwise a field path. A field needs a Collection. An empty string counts
 * as absent, as it does in storage. Never quotes the names.
 */
export function noteTargetProblem(t: { dbName: string; collection?: string; field?: string }): string | null {
  const collection = t.collection ?? '';
  const field = t.field ?? '';
  const db = nameProblem('a database name', t.dbName);
  if (db !== null) return db;
  if (collection !== '') {
    const coll = nameProblem('a collection name', collection);
    if (coll !== null) return coll;
  }
  if (field !== '') {
    if (collection === '') return 'a field note needs a collection';
    return fieldProblem(field);
  }
  return null;
}
