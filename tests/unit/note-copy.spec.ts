import { describe, expect, it } from 'vitest';
import {
  ADD_A_NOTE,
  AGENTS_READ_SENTENCE,
  COLLECTION_NOTE_LABEL,
  HIDDEN_HERE,
  NOTES_HEADING,
  NOTE_ORIGIN_HINT,
  NOT_SEEN_HEADING,
  THIS_CONNECTION_ONLY,
  COPY_NOTES_LABEL,
  confirmDeleteSharedTitle,
  kindPhrase,
  valueWarning,
} from '../../src/features/notes/noteCopy';

describe('note copy', () => {
  it('names each kind of value the scan finds', () => {
    expect(kindPhrase('email')).toBe('an email address');
    expect(kindPhrase('objectId')).toBe('an ObjectId');
    expect(kindPhrase('uuid')).toBe('a UUID');
    expect(kindPhrase('digits')).toBe('a long number');
  });

  it('words the value warning exactly as the service refuses, joining kinds with "and"', () => {
    expect(valueWarning(['email'])).toBe(
      'This looks like it contains an email address. Notes describe data and should not contain it.',
    );
    expect(valueWarning(['email', 'uuid'])).toBe(
      'This looks like it contains an email address and a UUID. Notes describe data and should not contain it.',
    );
    expect(valueWarning(['objectId', 'digits', 'uuid'])).toContain('an ObjectId and a long number and a UUID.');
  });

  it('asks about a shared Note by the Family’s name', () => {
    expect(confirmDeleteSharedTitle('Production')).toBe('Delete this note for every connection in Production?');
  });

  it('keeps the words the spec fixes', () => {
    expect(AGENTS_READ_SENTENCE).toBe('Agents can read every note on a connection you share with them.');
    expect(HIDDEN_HERE).toBe('Hidden on this connection');
    expect(COLLECTION_NOTE_LABEL).toBe('Collection note');
    expect(ADD_A_NOTE).toBe('Add a note');
    expect(NOT_SEEN_HEADING).toBe('Not seen in this sample');
    expect(NOTES_HEADING).toBe('Notes');
    expect(THIS_CONNECTION_ONLY).toBe('This connection only');
    expect(COPY_NOTES_LABEL).toBe("Copy this collection's notes to the new name");
  });

  it('gives each origin a hint that speaks of a note', () => {
    expect(NOTE_ORIGIN_HINT).toEqual({
      shared: 'Comes from the family and applies to every member',
      override: 'This connection has its own version of a shared note',
      local: 'Belongs to this connection only',
    });
  });
});
