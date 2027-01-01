import type { Document } from 'mongodb';
import { ValidationError } from '../errors.ts';
import { parseEjsonDocument } from './ejson.ts';

const LOGIC: ReadonlySet<string> = new Set(['$and', '$or', '$nor']);

/** What ends a stream: no document comes with these, so no filter may hide them. */
const ENDS = ['drop', 'rename', 'dropDatabase', 'invalidate'];

function isCondition(value: unknown): value is Document {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && !('_bsontype' in value);
}

function onDocument(filter: Document): Document {
  const out: [string, unknown][] = [];
  for (const [key, value] of Object.entries(filter)) {
    if (key === '$comment') continue;
    if (LOGIC.has(key)) {
      if (!Array.isArray(value) || !value.every(isCondition)) throw new ValidationError(`${key} takes a list of conditions.`);
      out.push([key, value.map(onDocument)]);
    } else if (key.startsWith('$')) {
      throw new ValidationError(
        `The Live filter does not support ${key}. Use field conditions, with $and, $or or $nor.`,
      );
    } else {
      out.push([`fullDocument.${key}`, value]);
    }
  }
  // Not a plain assignment: a field may be named `__proto__`.
  return Object.fromEntries(out);
}

/**
 * The pipeline a live tail's filter becomes (W21 §1.1): the same conditions, on
 * the event's `fullDocument`. Operators that carry field paths of their own
 * (`$expr`, `$jsonSchema`) are refused rather than left to match nothing. An
 * event without a document (a delete) matches no filter: on its own, a
 * condition like `{ a: null }` would be true of it.
 */
export function livePipeline(filterText: string): Document[] {
  if (filterText.trim() === '') return [];
  const match = onDocument(parseEjsonDocument<Document>(filterText, 'filter'));
  return Object.keys(match).length === 0 ? [] : [
    { $match: { $or: [{ operationType: { $in: ENDS } }, { $and: [{ fullDocument: { $type: 'object' } }, match] }] } },
  ];
}
