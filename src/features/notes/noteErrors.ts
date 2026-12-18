import type { NoteValueKind } from '@shared/types';
import { isIpcError } from '../../api/atelier';

/** The kinds a VALIDATION from the value scan names, or null for any other failure. */
export function detectedKinds(err: unknown): NoteValueKind[] | null {
  if (!isIpcError(err) || err.code !== 'VALIDATION') return null;
  const details = err.details;
  if (typeof details !== 'object' || details === null || !('kinds' in details)) return null;
  const kinds = (details as { kinds: unknown }).kinds;
  return Array.isArray(kinds) && kinds.length > 0 ? (kinds as NoteValueKind[]) : null;
}
