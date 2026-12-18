import { z } from 'zod';
import type { NoteValueKind } from '@shared/types';
import { noteTargetProblem, noteTextProblem, normalizeNoteText, scanNoteValues } from '../services/noteText.ts';
import { AgentToolError, invalidInput } from './errorMap.ts';
import { connectionIdField } from './findOptions.ts';

/**
 * The input of `submit_notes` (X31 §5.4) and its checks 3 and 4. The schema
 * checks only the shape: what a Note may hold is check 3, after the gates and
 * the namespace check, so a bad Note on a closed Connection still reports the
 * Connection first. Both checks hold the rules X31 §3 gives every writer, by
 * calling the same module the user's editor goes through.
 */

/** The most Notes one call may submit. */
export const MAX_NOTES_PER_CALL = 50;
/** A bound on what the schema accepts before check 3 refuses it: no Agent input is unbounded. */
const MAX_RAW = 4096;

const name = (description: string) => z.string().min(1).max(256).meta({ description });

export const submitNotesInputSchema = z.strictObject({
  connectionId: connectionIdField(),
  database: name('The database the Notes are about, as list_databases returns it.'),
  collection: name('The collection the Notes are about. Leave it out to note the database itself.').optional(),
  notes: z
    .array(
      z.strictObject({
        field: z
          .string()
          .max(MAX_RAW)
          .optional()
          .meta({ description: 'The dotted field path the Note describes, such as "customer.id". Leave it out for the Note on the collection, or on the database when collection is left out.' }),
        text: z
          .string()
          .max(MAX_RAW)
          .meta({ description: 'What the field, collection or database means, in plain text of 1 to 500 characters; it may span lines. Describe the data, never copy it: an email, an id or a long number is refused.' }),
      }),
    )
    .min(1)
    .max(MAX_NOTES_PER_CALL)
    .meta({ description: `1 to ${MAX_NOTES_PER_CALL} Notes, at most one per target.` }),
});

export type SubmitNotesInput = z.infer<typeof submitNotesInputSchema>;

/** One item once check 3 passed: `field` is '' for the Note on the collection or the database, `text` is trimmed. */
export interface CheckedNote {
  index: number;
  field: string;
  text: string;
}

const NAME_ACCEPTED = 'A name of 1 to 255 characters without control, format or separator characters is accepted';
const FIELD_ACCEPTED =
  'A dotted field path of 1 to 255 characters, with a collection, no empty segment, no segment that starts with $, no all-digit segment and no control, format or separator character, is accepted';
const TEXT_ACCEPTED = 'Plain text of 1 to 500 characters after trimming, without control, format or separator characters other than line feeds and tabs, is accepted';
const ONCE_ACCEPTED = 'Each field, and the collection or database itself, is accepted once per call';

/**
 * Check 3: the database and collection names, then per item, in order, its
 * target, its text and whether an earlier item named the same target. Throws
 * INVALID_INPUT naming the argument, never its value. Returns the items with
 * their text trimmed, as a Note stores it.
 */
export function checkNotes(input: SubmitNotesInput): CheckedNote[] {
  const collection = input.collection ?? '';
  const dbProblem = noteTargetProblem({ dbName: input.database });
  if (dbProblem !== null) throw invalidInput('database', dbProblem, NAME_ACCEPTED);
  // With no collection this reads as the database again, which just passed.
  const collectionProblem = noteTargetProblem({ dbName: input.database, collection });
  if (collectionProblem !== null) throw invalidInput('collection', collectionProblem, NAME_ACCEPTED);
  const seen = new Set<string>();
  return input.notes.map((item, index) => {
    const key = `notes[${index}]`;
    // An empty path would read as the Note on the collection: refused rather than guessed.
    if (item.field === '') throw invalidInput(`${key}.field`, 'is empty', FIELD_ACCEPTED);
    const field = item.field ?? '';
    const targetProblem = noteTargetProblem({ dbName: input.database, collection, field });
    if (targetProblem !== null) throw invalidInput(`${key}.field`, targetProblem, FIELD_ACCEPTED);
    const textProblem = noteTextProblem(item.text);
    if (textProblem !== null) throw invalidInput(`${key}.text`, textProblem, TEXT_ACCEPTED);
    if (seen.has(field)) throw invalidInput(key, 'names the same target as an earlier note', ONCE_ACCEPTED);
    seen.add(field);
    return { index, field, text: normalizeNoteText(item.text) };
  });
}

const KIND_PHRASE: Record<NoteValueKind, string> = {
  email: 'an email address',
  objectId: 'an ObjectId',
  uuid: 'a UUID',
  digits: 'a long number',
};

/**
 * Check 4, the value scan, over every piece of text the Agent submitted: the
 * database and collection names, each field path and each Note. A name or a
 * path is stored and shown like the Note itself, and other Agents read it
 * back, so a value hidden there is refused like one in the text. Refused with
 * NOTE_HAS_VALUE naming each argument that holds a value and the kinds found;
 * no submitted text is quoted, since any of it may be the value. Nothing is
 * written when any item is refused.
 */
export function assertNoValues(target: { database: string; collection: string }, notes: readonly CheckedNote[]): void {
  // An absent collection or field is '', in which the scan finds nothing.
  const pieces: Array<[string, string]> = [['database', target.database], ['collection', target.collection]];
  for (const note of notes) {
    pieces.push([`notes[${note.index}].field`, note.field], [`notes[${note.index}].text`, note.text]);
  }
  const hits: string[] = [];
  for (const [argument, text] of pieces) {
    const kinds = scanNoteValues(text);
    if (kinds.length > 0) hits.push(`${argument}: ${kinds.map((k) => KIND_PHRASE[k]).join(' and ')}`);
  }
  if (hits.length === 0) return;
  throw new AgentToolError(
    'NOTE_HAS_VALUE',
    `These Notes hold what looks like a value copied from the data: ${hits.join('; ')}. Notes, and the names and field paths they sit on, describe data and must not contain it. Nothing was saved or proposed.`,
  );
}
