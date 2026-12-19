import type { Database } from 'better-sqlite3';
import type { NotesChangedEvent } from '@shared/types';
import { NotesRepo } from '../../electron/db/repositories/NotesRepo';
import { NotesService } from '../../electron/services/NotesService';
import { createTempCipher } from './db';

/** A Notes repo and service over `db`, sealing with the fixed test cipher; `emit` collects what main would push. */
export function createNotes(
  db: Database,
  emit: (event: NotesChangedEvent) => void = () => undefined,
): { repo: NotesRepo; svc: NotesService } {
  const repo = new NotesRepo(db, createTempCipher());
  return { repo, svc: new NotesService({ repo, emit }) };
}
