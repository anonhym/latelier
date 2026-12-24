import { FIND_OPTION_NAMES } from '../../utils/findOptionNames';

/**
 * Everything a script can call, for completion, markers, hints and hover
 * (W19 §4). The renderer cannot import the runner's own lists, so a unit test
 * compares this with them in both directions: nothing offered that would be
 * refused, nothing callable left out.
 */

/** What a call gives back, as far as the editor needs to know to continue the chain. */
export type SurfaceType = 'db' | 'admin' | 'collection' | 'cursor' | 'value';

export interface SurfaceEntry {
  name: string;
  /** Parameter names in order; a trailing `?` marks an optional one. */
  params: readonly string[];
  returns: SurfaceType;
  summary: string;
  /** Names the `options` parameter takes. */
  options?: readonly string[];
}

export function signatureOf(entry: SurfaceEntry): string {
  return `${entry.name}(${entry.params.join(', ')})`;
}

const entry = (
  name: string,
  params: readonly string[],
  returns: SurfaceType,
  summary: string,
  options?: readonly string[],
): SurfaceEntry => ({ name, params, returns, summary, options });

const COMMON = ['maxTimeMS', 'comment', 'hint', 'collation', 'let'] as const;
const WRITE = ['collation', 'comment', 'hint', 'let', 'writeConcern'] as const;
const UPDATE = ['upsert', 'arrayFilters', ...WRITE] as const;
const FIND_ONE_AND = ['returnDocument', 'projection', 'sort', 'includeResultMetadata', 'maxTimeMS', ...WRITE] as const;
const INSERT = ['ordered', 'comment', 'writeConcern', 'bypassDocumentValidation'] as const;
const INDEX = [
  'unique', 'name', 'sparse', 'partialFilterExpression', 'expireAfterSeconds', 'collation', 'hidden',
  'wildcardProjection', 'weights', 'default_language', 'language_override',
] as const;
/** Options that mean something in a script; the rest are the driver's plumbing. */
const FIND_OPTIONS = [...FIND_OPTION_NAMES].filter(
  (name) => !name.startsWith('promote') && !['session', 'signal', 'timeout', 'explain', 'projection'].includes(name),
);

const COLLECTION: readonly SurfaceEntry[] = [
  entry('find', ['filter?', 'projection?', 'options?'], 'cursor', 'Find documents.', FIND_OPTIONS),
  entry('findOne', ['filter?', 'projection?', 'options?'], 'value', 'The first matching document, or null.', FIND_OPTIONS),
  entry('aggregate', ['pipeline', 'options?'], 'cursor', 'Run an aggregation pipeline.', ['allowDiskUse', 'batchSize', ...COMMON]),
  entry('countDocuments', ['filter?', 'options?'], 'value', 'Count the matching documents.', ['limit', 'skip', ...COMMON]),
  entry('count', ['filter?', 'options?'], 'value', 'Same as countDocuments.', ['limit', 'skip', ...COMMON]),
  entry('estimatedDocumentCount', ['options?'], 'value', "Count from the collection's metadata: fast, not exact.", ['maxTimeMS', 'comment']),
  entry('distinct', ['field', 'filter?', 'options?'], 'value', 'The different values of one field.', ['maxTimeMS', 'comment', 'collation', 'hint']),
  entry('insertOne', ['document', 'options?'], 'value', 'Insert one document.', INSERT),
  entry('insertMany', ['documents', 'options?'], 'value', 'Insert an array of documents.', INSERT),
  entry('updateOne', ['filter', 'update', 'options?'], 'value', 'Update the first matching document.', [...UPDATE, 'sort']),
  entry('updateMany', ['filter', 'update', 'options?'], 'value', 'Update every matching document.', UPDATE),
  entry('replaceOne', ['filter', 'replacement', 'options?'], 'value', 'Replace the first matching document.', ['upsert', ...WRITE]),
  entry('deleteOne', ['filter', 'options?'], 'value', 'Delete the first matching document.', WRITE),
  entry('deleteMany', ['filter', 'options?'], 'value', 'Delete every matching document.', WRITE),
  entry('findOneAndUpdate', ['filter', 'update', 'options?'], 'value', 'Update one document and return it.', ['upsert', 'arrayFilters', ...FIND_ONE_AND]),
  entry('findOneAndReplace', ['filter', 'replacement', 'options?'], 'value', 'Replace one document and return it.', ['upsert', ...FIND_ONE_AND]),
  entry('findOneAndDelete', ['filter', 'options?'], 'value', 'Delete one document and return it.', FIND_ONE_AND.filter((name) => name !== 'returnDocument')),
  entry('bulkWrite', ['operations', 'options?'], 'value', 'Run several writes in one call.', INSERT),
  entry('getIndexes', [], 'value', 'The indexes of this collection.'),
  entry('createIndex', ['keys', 'options?'], 'value', 'Create an index and return its name.', INDEX),
  entry('createIndexes', ['indexes', 'options?'], 'value', 'Create several indexes: an array of { key, name }.'),
  entry('dropIndex', ['name', 'options?'], 'value', 'Drop one index by name.'),
  entry('dropIndexes', ['options?'], 'value', 'Drop every index but _id.'),
  entry('listIndexes', ['options?'], 'cursor', 'The indexes, as a cursor.'),
  entry('indexes', ['options?'], 'value', 'Same as getIndexes.'),
  entry('indexExists', ['name'], 'value', 'Whether an index of that name exists.'),
  entry('indexInformation', ['options?'], 'value', 'The indexes and their keys, as one object.'),
  entry('options', [], 'value', 'The options this collection was created with.'),
  entry('isCapped', [], 'value', 'Whether this is a capped collection.'),
  entry('rename', ['newName', 'options?'], 'value', 'Rename this collection.', ['dropTarget']),
  entry('drop', ['options?'], 'value', 'Drop this collection.'),
  entry('listSearchIndexes', ['name?', 'options?'], 'cursor', 'The Atlas Search indexes, as a cursor.'),
  entry('createSearchIndex', ['description'], 'value', 'Create an Atlas Search index: { name, definition }.'),
  entry('createSearchIndexes', ['descriptions'], 'value', 'Create several Atlas Search indexes.'),
  entry('dropSearchIndex', ['name'], 'value', 'Drop an Atlas Search index.'),
  entry('updateSearchIndex', ['name', 'definition'], 'value', 'Change an Atlas Search index.'),
];

const CURSOR: readonly SurfaceEntry[] = [
  entry('toArray', [], 'value', 'Every document, as an array.'),
  entry('sort', ['keys'], 'cursor', 'Sort the results.'),
  entry('limit', ['n'], 'cursor', 'At most n documents.'),
  entry('skip', ['n'], 'cursor', 'Skip the first n documents.'),
  entry('projection', ['projection'], 'cursor', 'Choose the fields to return.'),
  entry('project', ['projection'], 'cursor', 'Same as projection.'),
  entry('forEach', ['callback'], 'value', 'Run a function on each document. Return false to stop.'),
  entry('map', ['callback'], 'cursor', 'Change each document as it is read.'),
  entry('next', [], 'value', 'The next document, or null at the end.'),
  entry('hasNext', [], 'value', 'Whether there is another document.'),
  entry('tryNext', [], 'value', 'The next document if one is ready, or null.'),
  entry('count', [], 'value', 'Count the matching documents on the server.'),
  entry('size', [], 'value', 'Same as count.'),
  entry('itcount', [], 'value', 'Count by reading every document.'),
  entry('explain', ['verbosity?'], 'value', 'The query plan.'),
  entry('pretty', [], 'cursor', 'Changes nothing here: results are always formatted.'),
  entry('filter', ['filter'], 'cursor', 'Replace the filter.'),
  entry('hint', ['keys'], 'cursor', 'Force an index, by its keys or its name.'),
  entry('min', ['keys'], 'cursor', 'The lower bound on the index given to hint.'),
  entry('max', ['keys'], 'cursor', 'The upper bound on the index given to hint, not included.'),
  entry('maxTimeMS', ['ms'], 'cursor', 'Stop the query on the server after this long.'),
  entry('batchSize', ['n'], 'cursor', 'Documents fetched per round trip.'),
  entry('collation', ['collation'], 'cursor', 'Language rules for comparing text: { locale, strength }.'),
  entry('comment', ['text'], 'cursor', "A note that shows in the server's logs and profiler."),
  entry('allowDiskUse', ['allow?'], 'cursor', 'Let a large sort use temporary files.'),
  entry('returnKey', ['value'], 'cursor', 'Return only the index keys.'),
  entry('showRecordId', ['value'], 'cursor', "Add each document's record id."),
  entry('close', [], 'value', 'Close the cursor early.'),
];

const DB: readonly SurfaceEntry[] = [
  entry('getCollection', ['name'], 'collection', 'A collection by name, whatever characters it holds.'),
  entry('collection', ['name'], 'collection', 'Same as getCollection.'),
  entry('getSiblingDB', ['name'], 'db', 'Another database on this connection.'),
  entry('getName', [], 'value', "This database's name."),
  entry('getCollectionNames', [], 'value', 'The names of the collections.'),
  entry('getCollectionInfos', ['filter?', 'options?'], 'value', 'The collections and views, with their options.'),
  entry('listCollections', ['filter?', 'options?'], 'cursor', 'The collections and views, as a cursor.'),
  entry('runCommand', ['command'], 'value', 'Run a database command.'),
  entry('command', ['command'], 'value', 'Same as runCommand.'),
  entry('adminCommand', ['command'], 'value', 'Run a command on the admin database.'),
  entry('runCursorCommand', ['command'], 'cursor', 'Run a command that returns a cursor.'),
  entry('admin', [], 'admin', 'Server-wide operations.'),
  entry('stats', [], 'value', 'Sizes and counts for this database.'),
  entry('createCollection', ['name', 'options?'], 'value', 'Create a collection or a view.', ['capped', 'size', 'max', 'validator', 'validationLevel', 'validationAction', 'viewOn', 'pipeline', 'timeseries', 'expireAfterSeconds', 'collation', 'clusteredIndex']),
  entry('dropCollection', ['name'], 'value', 'Drop a collection.'),
  entry('renameCollection', ['from', 'to', 'options?'], 'value', 'Rename a collection.', ['dropTarget']),
  entry('dropDatabase', [], 'value', 'Drop this whole database.'),
  entry('createIndex', ['collection', 'keys', 'options?'], 'value', 'Create an index on a collection.', INDEX),
  entry('indexInformation', ['collection'], 'value', "A collection's indexes and their keys."),
  entry('profilingLevel', [], 'value', 'The profiler setting.'),
  entry('setProfilingLevel', ['level'], 'value', 'Set the profiler to "off", "slow_only" or "all".'),
];

const ADMIN: readonly SurfaceEntry[] = [
  entry('command', ['command'], 'value', 'Run a command on the admin database.'),
  entry('listDatabases', ['options?'], 'value', 'The databases and their sizes.'),
  entry('serverStatus', [], 'value', "The server's current state."),
  entry('serverInfo', [], 'value', "The server's version and build."),
  entry('buildInfo', [], 'value', 'Same as serverInfo.'),
  entry('ping', [], 'value', 'Check that the server answers.'),
  entry('validateCollection', ['name', 'options?'], 'value', "Check a collection's data and indexes."),
  entry('replSetGetStatus', [], 'value', 'The state of the replica set.'),
];

/** The callable members of each kind of object, in the order they are worth showing. */
export const SURFACE: Readonly<Record<Exclude<SurfaceType, 'value'>, readonly SurfaceEntry[]>> = {
  db: DB,
  admin: ADMIN,
  collection: COLLECTION,
  cursor: CURSOR,
};

const BY_NAME = {
  db: new Map(DB.map((e) => [e.name, e])),
  admin: new Map(ADMIN.map((e) => [e.name, e])),
  collection: new Map(COLLECTION.map((e) => [e.name, e])),
  cursor: new Map(CURSOR.map((e) => [e.name, e])),
} as const;

export function surfaceEntry(on: SurfaceType, name: string): SurfaceEntry | undefined {
  return on === 'value' ? undefined : BY_NAME[on].get(name);
}

export interface GlobalEntry {
  name: string;
  type: 'variable' | 'function' | 'class' | 'namespace';
  /** Present when it is called; the constructors take `new`. */
  params?: readonly string[];
  summary: string;
}

/** What the runner puts in a script's context. */
export const GLOBALS: readonly GlobalEntry[] = [
  { name: 'db', type: 'variable', summary: 'The current database. db.name is the collection called name.' },
  { name: 'use', type: 'function', params: ['name'], summary: 'Switch db to another database.' },
  { name: 'print', type: 'function', params: ['...values'], summary: 'Print to the output panel.' },
  { name: 'printjson', type: 'function', params: ['value'], summary: 'Print a value as Extended JSON.' },
  { name: 'sleep', type: 'function', params: ['ms'], summary: "Wait. The script's timeout still applies." },
  { name: 'console', type: 'variable', summary: 'console.log, .warn and .error print to the output panel.' },
  { name: 'signal', type: 'variable', summary: 'Kept for older scripts. It never fires.' },
  { name: 'EJSON', type: 'namespace', summary: 'Read and write Extended JSON.' },
  { name: 'ObjectId', type: 'class', params: ['hex?'], summary: 'An ObjectId, new or from its 24 characters.' },
  { name: 'ISODate', type: 'function', params: ['text?'], summary: 'A date from ISO text, or now.' },
  { name: 'UUID', type: 'class', params: ['text?'], summary: 'A UUID, new or from its text.' },
  { name: 'NumberInt', type: 'function', params: ['value'], summary: 'A 32-bit integer.' },
  { name: 'NumberLong', type: 'function', params: ['value'], summary: 'A 64-bit integer.' },
  { name: 'NumberDecimal', type: 'function', params: ['text'], summary: 'A 128-bit decimal.' },
  { name: 'Int32', type: 'class', params: ['value'], summary: 'A 32-bit integer.' },
  { name: 'Long', type: 'class', params: ['value'], summary: 'A 64-bit integer.' },
  { name: 'Double', type: 'class', params: ['value'], summary: 'A floating-point number, kept as one.' },
  { name: 'Decimal128', type: 'class', params: ['text'], summary: 'A 128-bit decimal.' },
  { name: 'Binary', type: 'class', params: ['bytes', 'subtype?'], summary: 'Binary data.' },
  { name: 'Timestamp', type: 'class', params: ['{ t, i }'], summary: "MongoDB's internal timestamp. Use a date for your own." },
  { name: 'Code', type: 'class', params: ['source', 'scope?'], summary: 'JavaScript stored as a value.' },
  { name: 'MinKey', type: 'class', params: [], summary: 'Sorts before every other value.' },
  { name: 'MaxKey', type: 'class', params: [], summary: 'Sorts after every other value.' },
];

export const GLOBAL_BY_NAME: ReadonlyMap<string, GlobalEntry> = new Map(GLOBALS.map((g) => [g.name, g]));

/** What to write instead of a collection method mongosh has, or used to have, and a script here cannot call. */
export const NOT_HERE: ReadonlyMap<string, string> = new Map([
  ['insert', 'use insertOne or insertMany'],
  ['update', 'use updateOne or updateMany'],
  ['remove', 'use deleteOne or deleteMany'],
  ['save', 'use insertOne, or replaceOne with { upsert: true }'],
  ['findAndModify', 'use findOneAndUpdate, findOneAndReplace or findOneAndDelete'],
  ['ensureIndex', 'use createIndex'],
  ['mapReduce', "L'Atelier does not support it: use aggregate"],
  ['stats', 'use aggregate([{ $collStats: { storageStats: {} } }])'],
  ['explain', 'call it on the cursor: find(…).explain()'],
  ['renameCollection', 'use rename'],
  ['watch', "L'Atelier does not support change streams"],
  ['initializeOrderedBulkOp', "L'Atelier does not support it: use bulkWrite"],
  ['initializeUnorderedBulkOp', "L'Atelier does not support it: use bulkWrite with { ordered: false }"],
]);
