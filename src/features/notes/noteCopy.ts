import type { NoteValueKind, SettingOrigin } from '@shared/types';

/** What the value warning calls each kind of value the scan can find. Mirrors the sentence the service refuses with. */
const KIND_PHRASE: Record<NoteValueKind, string> = {
  email: 'an email address',
  objectId: 'an ObjectId',
  uuid: 'a UUID',
  digits: 'a long number',
};

export function kindPhrase(kind: NoteValueKind): string {
  return KIND_PHRASE[kind];
}

/** "an email address and a UUID": the kinds, in the order given, joined by " and ". */
export function valueWarning(kinds: readonly NoteValueKind[]): string {
  return `This looks like it contains ${kinds.map(kindPhrase).join(' and ')}. Notes describe data and should not contain it.`;
}

/** The hover text of each origin badge, in the words of a Note. */
export const NOTE_ORIGIN_HINT: Record<SettingOrigin, string> = {
  shared: 'Comes from the family and applies to every member',
  override: 'This connection has its own version of a shared note',
  local: 'Belongs to this connection only',
};

export const AGENTS_READ_SENTENCE = 'Agents can read every note on a connection you share with them.';
export const HIDDEN_HERE = 'Hidden on this connection';
export const COLLECTION_NOTE_LABEL = 'Collection note';
export const ADD_A_NOTE = 'Add a note';
export const NOT_SEEN_HEADING = 'Not seen in this sample';
export const NOTES_HEADING = 'Notes';
export const THIS_CONNECTION_ONLY = 'This connection only';

export function confirmDeleteSharedTitle(familyName: string): string {
  return `Delete this note for every connection in ${familyName}?`;
}

export const COPY_NOTES_LABEL = "Copy this collection's notes to the new name";

/** Keep was refused because an Agent replaced the Note after the user was shown it. */
export const NOTE_CHANGED = 'This note changed while you were looking at it. Check it again.';
