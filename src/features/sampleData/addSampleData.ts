import type { IpcApi } from '@shared/ipc';
import { getErrorMessage, mayHaveWritten } from '../../api/atelier';
import { SAMPLE_DB, type SampleCollection } from './sampleDataset';

export const SYSTEM_DBS: ReadonlySet<string> = new Set(['admin', 'config', 'local']);

/**
 * Whether a whole listing (system databases included) says the server holds no
 * database of the user's. Every server has system databases, so a listing with
 * none of them is one the user may not read in full: that is "could not read",
 * not "empty".
 */
export function isEmptyServer(names: readonly string[]): boolean {
  return names.length > 0 && names.every((name) => SYSTEM_DBS.has(name));
}

export interface WrittenCount {
  name: string;
  count: number;
}

export type SampleDataOutcome =
  | { ok: true; written: WrittenCount[] }
  | {
      ok: false;
      message: string;
      /** What is on the server now, collection by collection; empty when nothing is. */
      written: WrittenCount[];
      /** The collection whose write got no answer, so it may hold documents that are not counted. */
      unsure?: string;
    };

const nothing = (message: string): SampleDataOutcome => ({ ok: false, message, written: [] });

/**
 * Creates the sample database (W01 §14.7.1), or writes nothing when it is there
 * already or cannot be checked for. A failure part-way keeps what landed and
 * says what that is: dropping it is the user's call.
 */
export async function addSampleData(
  api: { meta: Pick<IpcApi['meta'], 'listDatabases'>; doc: Pick<IpcApi['doc'], 'insertMany'> },
  connectionId: string,
  data: readonly SampleCollection[],
): Promise<SampleDataOutcome> {
  let names: string[];
  try {
    names = (await api.meta.listDatabases({ connectionId, includeSystem: true })).map((d) => d.name);
  } catch (e) {
    return nothing(getErrorMessage(e, 'Could not list the databases.'));
  }
  if (names.length === 0) {
    return nothing(`The server did not list its databases, so there is no telling whether ${SAMPLE_DB} exists.`);
  }
  // MongoDB refuses two database names that differ only by case.
  if (names.some((name) => name.toLowerCase() === SAMPLE_DB)) {
    return nothing(`${SAMPLE_DB} already exists on this server.`);
  }

  const written: WrittenCount[] = [];
  for (const { name, docs } of data) {
    try {
      const { insertedCount } = await api.doc.insertMany({
        connectionId,
        dbName: SAMPLE_DB,
        collection: name,
        docsJson: JSON.stringify(docs),
      });
      written.push({ name, count: insertedCount });
    } catch (e) {
      // A batch that stops part-way says how many documents had landed.
      const count = (e as { details?: { insertedCount?: unknown } } | null)?.details?.insertedCount;
      if (typeof count === 'number' && count > 0) written.push({ name, count });
      return {
        ok: false,
        message: getErrorMessage(e, `Could not write ${name}.`),
        written,
        ...(mayHaveWritten(e) ? { unsure: name } : {}),
      };
    }
  }
  return { ok: true, written };
}

/** `50 customers, 30 products and 500 orders`. */
export function writtenText(written: readonly WrittenCount[]): string {
  const parts = written.map(({ name, count }) => `${count} ${name}`);
  const last = parts.pop() ?? '';
  return parts.length === 0 ? last : `${parts.join(', ')} and ${last}`;
}

/** What a failed attempt left behind, in one or two sentences. */
export function leftBehindText(outcome: Extract<SampleDataOutcome, { ok: false }>): string {
  const { written, unsure } = outcome;
  const sentences: string[] = [];
  if (written.length > 0) sentences.push(`${SAMPLE_DB} now holds ${writtenText(written)}.`);
  if (unsure) sentences.push(`The connection dropped while writing ${unsure}, so some of them may be there too.`);
  if (sentences.length === 0) return 'Nothing was written.';
  return `${sentences.join(' ')} Drop ${SAMPLE_DB} before trying again.`;
}
