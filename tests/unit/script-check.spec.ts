import { describe, expect, it } from 'vitest';
import { checkScript } from '../../src/components/scriptEditor/scriptCheck';
import { nearestName } from '../../src/utils/nearestName';
import { syntaxErrorOf, topLevelUses } from '../../src/utils/scriptTopLevel';

/** Each problem as `marked text: message`, warnings starred. */
const check = (source: string): string[] =>
  checkScript(source).map((p) => `${p.severity === 'warning' ? '*' : ''}${source.slice(p.from, p.to)}: ${p.message}`);

describe('checkScript: scripts with nothing wrong', () => {
  it.each([
    '',
    '// use shop',
    'const u = db.users.findOne(); u.name',
    'db.users.find({ age: { $gt: 3 } }).sort({ age: 1 }).limit(5)',
    'use("shop"); db.orders.countDocuments()',
    'const show = 1; show',
    'for (const d of db.c.find()) { print(d) }',
    'async function f() { for await (const d of db.c.find()) { await d; } return 1; } f()',
    'const f = async () => { await db.c.findOne() }',
    // The name, the collection or the object is only known as it runs.
    'db[name].fnd()',
    'const c = db.c; c.fnd()',
    'const q = { $gtt: 1 }; db.c.find(q)',
    'db.c.find({ [key]: 1, ...rest })',
    'db.c.findOne().anything()',
    'db.c.nope?.()',
    'if (db.c.nope) {}',
    'db.c.find().hasOwnProperty("x")',
    'db.toString()',
    'mine.then(f).catch(g)',
    // Some other `db`.
    'const db = connect(); db.c.fnd()',
    'function f(db) { db.c.fnd() }',
    'each((db) => db.c.fnd())',
    'const { db } = env; db.c.fnd()',
    'const { db = 1 } = env; db.c.fnd()',
    'const { a: db } = env; db.c.fnd()',
    'db = connect(); db.c.fnd()',
  ])('%s', (source) => {
    expect(check(source)).toEqual([]);
  });

  it('source too deep for the parser is not called wrong', () => {
    expect(checkScript(`db.c.find(${'{a:'.repeat(5000)}1${'}'.repeat(5000)})`)).toEqual([]);
  });
});

describe('checkScript: the source itself', () => {
  it.each([
    ['const x = ;', [';: Unexpected token']],
    ['const a = 1;\nconst a = 2;', ["a: Identifier 'a' has already been declared"]],
    ['db.c.find({', ['{: Unexpected token']],
    ['use shop', ['use shop: "use" is a function in a script: write use("shop")']],
    ['db.a.find();\n  use my-shop;\ndb.b.find()', ['use my-shop;: "use" is a function in a script: write use("my-shop")']],
    ['show dbs', ['show dbs: "show" only works at the mongosh prompt: write db.admin().listDatabases()']],
    ['show databases', ['show databases: "show" only works at the mongosh prompt: write db.admin().listDatabases()']],
    ['show collections\n', ['show collections: "show" only works at the mongosh prompt: write db.getCollectionNames()']],
    ['use   "shop" ;', ['use   "shop" ;: "use" is a function in a script: write use("shop")']],
    ['use shop now', ['s: Unexpected token']],
    ['reuse shop', ['s: Unexpected token']],
  ])('%s', (source, expected) => {
    expect(check(source)).toEqual(expected);
  });

  it('a syntax error hides the rest: the tree would be a guess', () => {
    expect(check('db.c.fnd();\nconst x = ;')).toHaveLength(1);
  });

  it('marks each await, for await and return outside a function, among the others, in order', () => {
    const source = 'await db.c.fnd();\nfor /* x */ await (const d of db.c.find()) { d }\nawait (1);\nreturn 1';
    expect(check(source)).toEqual([
      'await: database calls already wait here: remove "await"',
      'fnd: a collection has no method "fnd". Did you mean find?',
      'for /* x */ await: a loop over a cursor already waits here: write "for (… of …)" without "await"',
      'await: database calls already wait here: remove "await"',
      'return: "return" only works inside a function: end the script with the value instead',
    ]);
  });
});

describe('checkScript: methods', () => {
  it.each([
    ['db.c.fnd()', 'fnd: a collection has no method "fnd". Did you mean find?'],
    ['db.getSiblingDB("x").getCollection(n).updateone({}, {})', 'updateone: a collection has no method "updateone". Did you mean updateOne?'],
    ['db.c.find()\n  .limitt(1)', 'limitt: a cursor has no method "limitt". Did you mean limit?'],
    ['db.c.find().readPref("x")', 'readPref: a cursor has no method "readPref"'],
    ['db.getCollectionName()', 'getCollectionName: db has no method "getCollectionName". Did you mean getCollectionNames?'],
    ['db.admin().pong()', 'pong: db.admin() has no method "pong". Did you mean ping?'],
    ['db.c.toString()', 'toString: a collection has no method "toString"'],
    ['db = db.getSiblingDB("x"); db.c.fnd()', 'fnd: a collection has no method "fnd". Did you mean find?'],
    ['let x; x = 5; db.c.fnd()', 'fnd: a collection has no method "fnd". Did you mean find?'],
    ['const { db : x } = env; db.c.fnd()', 'fnd: a collection has no method "fnd". Did you mean find?'],
    ['const { mydb } = env; db.c.fnd()', 'fnd: a collection has no method "fnd". Did you mean find?'],
    ['const o = { db: 1 }; db.c.fnd()', 'fnd: a collection has no method "fnd". Did you mean find?'],
    ['db.c.insert({ a: 1 })', 'insert: a collection has no method "insert": use insertOne or insertMany'],
    ['db.c.update({}, {})', 'update: a collection has no method "update": use updateOne or updateMany'],
    ['db.c.remove({})', 'remove: a collection has no method "remove": use deleteOne or deleteMany'],
    ['db.c.save({})', 'save: a collection has no method "save": use insertOne, or replaceOne with { upsert: true }'],
    ['db.c.watch()', 'watch: a collection has no method "watch": L\'Atelier does not support change streams'],
    ['db.c.initializeOrderedBulkOp()', 'initializeOrderedBulkOp: a collection has no method "initializeOrderedBulkOp": L\'Atelier does not support it: use bulkWrite'],
    ['db.c.mapReduce(f, g)', 'mapReduce: a collection has no method "mapReduce": L\'Atelier does not support it: use aggregate'],
    ['db.c.find().insert()', 'insert: a cursor has no method "insert"'],
  ])('%s', (source, expected) => {
    expect(check(source)).toEqual([expected]);
  });

  it.each(['then', 'catch', 'finally'])('.%s() on a database call', (name) => {
    const text = `${name}: .${name}() is not available: a database call already gives its value. Instead, `;
    expect(check(`db.c.findOne().${name}(f)`)).toEqual([`${text}use the value directly, or try/catch`]);
    expect(check(`db.c.find().${name}(f)`)).toEqual([
      `${text}read the cursor with .toArray(), and use try/catch for errors`,
    ]);
  });
});

describe('checkScript: options where the projection goes', () => {
  it.each([
    ['db.c.find({}, { limit: 20 })', '{ limit: 20 }', 'find', 'limit: …'],
    ['db.c.findOne({}, { sort: { a: 1 }, skip: 1 })', '{ sort: { a: 1 }, skip: 1 }', 'findOne', 'sort: …, skip: …'],
    ['db.c.find({}, /* , */ { "hint": "a_1" })', '{ "hint": "a_1" }', 'find', 'hint: …'],
    ['db.c.find({}, { min: [1] })', '{ min: [1] }', 'find', 'min: …'],
  ])('%s', (source, marked, method, keys) => {
    expect(check(source)).toEqual([
      `${marked}: ${method}'s second argument is the projection. Pass options third: ${method}(filter, {}, { ${keys} })`,
    ]);
  });

  it.each([
    'db.c.find({}, { limit: 1 })',
    'db.c.find({}, { limit: true, skip: 0 })',
    'db.c.find({}, { limit: 1.0, skip: 0x0, max: 1e0, min: 0b1 })',
    'db.c.find({}, { limit: n })',
    'db.c.find({}, { limit })',
    'db.c.find({}, { limit: 20, name: 1 })',
    'db.c.find({}, { limit: 20, ...rest })',
    'db.c.find({}, { limit: 20, [key]: 1 })',
    'db.c.find({}, { limit: 20 }, {})',
    'db.c.find(...args, { limit: 20 })',
    'db.c.find(...{ limit: 20 })',
    'db.c.find({}, {})',
    'db.c.find({}, projection)',
    'db.c.countDocuments({}, { limit: 20 })',
  ])('nothing at %s', (source) => {
    expect(check(source)).toEqual([]);
  });

  it.each(['/* a */ {}, { limit: 1_0 }', '{}, // a\n{ limit: 20 }', '{}, { limit: 20 /* b */ }'])('sees past what is no argument in %s', (args) => {
    expect(check(`db.c.find(${args})`)).toHaveLength(1);
  });
});

describe('checkScript: severity', () => {
  it('is an error where the script cannot run, and a warning where it may', () => {
    const severities = (source: string) => checkScript(source).map((p) => p.severity);
    for (const source of ['await 1', 'use shop', 'const x = ;', 'db.c.fnd()', 'db.c.find({}, { limit: 20 })']) {
      expect(severities(source), source).toEqual(['error']);
    }
    expect(severities('db.c.find({ a: { $gtt: 1 } })')).toEqual(['warning']);
  });
});

describe('checkScript: operators', () => {
  it.each([
    ['db.c.find({ a: { $gtt: 1 } })', '*$gtt: unknown operator $gtt. Did you mean $gt?'],
    ['db.c.find({ $or: [{ a: { "$exsits": true } }] })', '*"$exsits": unknown operator $exsits. Did you mean $exists?'],
    ['db.c.updateOne({}, { $sett: { a: 1 } })', '*$sett: unknown operator $sett. Did you mean $set?'],
    ['db.c.updateOne({}, [{ $set: { a: { $conact: [] } } }])', '*$conact: unknown operator $conact. Did you mean $concat?'],
    ['db.c.aggregate([{ $mtch: {} }])', '*$mtch: unknown operator $mtch. Did you mean $match?'],
    ['db.c.aggregate([{ $group: { _id: 1, n: { $summ: 1 } } }])', '*$summ: unknown operator $summ. Did you mean $sum?'],
  ])('%s', (source, expected) => {
    expect(check(source)).toEqual([expected]);
  });

  it.each([
    // Nothing like it: it may be newer than the list.
    'db.c.aggregate([{ $somethingNew: {} }])',
    'db.c.updateOne({}, { $set: { a: { $gtt: 1 } } })',
    'db.c.aggregate([{ $project: { a: { $literal: { $gtt: 1 } } } }])',
    ...['$jsonSchema', '$search', '$searchMeta', '$vectorSearch'].map((key) => `db.c.aggregate([{ ${key}: { a: { $gtt: 1 } } }])`),
    'db.c.find({ _id: { $oid: "507f1f77bcf86cd799439011" }, t: { $regex: "a", $options: "i" } })',
    'db.c.insertOne({ $gtt: 1 })',
    'db.c.find({}, { a: { $slicee: 1 } })',
    'db.c.find({ gtt: 1, [$gtt]: 2 })',
    'db.c.find({ a: f({ $gtt: 1 }) })',
  ])('nothing at %s', (source) => {
    expect(check(source)).toEqual([]);
  });
});

describe('checkScript: real operators', () => {
  // From the MongoDB manual, not from the app's catalog: a real name missing there must not read as a typo.
  const REAL = (
    '$abs $accumulator $acos $acosh $add $addFields $addToSet $all $allElementsTrue $and ' +
    '$anyElementTrue $arrayElemAt $arrayToObject $asin $asinh $atan $atan2 $atanh $avg $binarySize ' +
    '$bit $bitAnd $bitNot $bitOr $bitXor $bitsAllClear $bitsAllSet $bitsAnyClear $bitsAnySet $bottom ' +
    '$bottomN $box $bsonSize $bucket $bucketAuto $ceil $center $centerSphere $changeStream ' +
    '$changeStreamSplitLargeEvent $cmp $collStats $comment $concat $concatArrays $cond $convert $cos ' +
    '$cosh $count $covariancePop $covarianceSamp $currentDate $currentOp $dateAdd $dateDiff ' +
    '$dateFromParts $dateFromString $dateSubtract $dateToParts $dateToString $dateTrunc $dayOfMonth ' +
    '$dayOfWeek $dayOfYear $degreesToRadians $denseRank $densify $derivative $divide $documentNumber ' +
    '$documents $each $elemMatch $eq $exists $exp $expMovingAvg $expr $facet $fill $filter $first ' +
    '$firstN $floor $function $geoIntersects $geoNear $geoWithin $geometry $getField $graphLookup ' +
    '$group $gt $gte $hour $ifNull $in $inc $indexOfArray $indexOfBytes $indexOfCP $indexStats ' +
    '$integral $isArray $isNumber $isoDayOfWeek $isoWeek $isoWeekYear $jsonSchema $last $lastN $let ' +
    '$limit $linearFill $listLocalSessions $listSampledQueries $listSearchIndexes $listSessions ' +
    '$literal $ln $locf $log $log10 $lookup $lt $lte $ltrim $map $match $max $maxDistance $maxN ' +
    '$median $merge $mergeObjects $meta $millisecond $min $minDistance $minN $minute $mod $month ' +
    '$mul $multiply $ne $near $nearSphere $nin $nor $not $objectToArray $or $out $percentile ' +
    '$planCacheStats $polygon $pop $position $pow $project $pull $pullAll $push $querySettings ' +
    '$queryStats $radiansToDegrees $rand $range $rank $redact $reduce $regex $regexFind ' +
    '$regexFindAll $regexMatch $rename $replaceAll $replaceOne $replaceRoot $replaceWith ' +
    '$reverseArray $round $rtrim $sample $sampleRate $search $searchMeta $second $set $setDifference ' +
    '$setEquals $setField $setIntersection $setIsSubset $setOnInsert $setUnion $setWindowFields ' +
    '$shardedDataDistribution $shift $sin $sinh $size $skip $slice $sort $sortArray $sortByCount ' +
    '$split $sqrt $stdDevPop $stdDevSamp $strLenBytes $strLenCP $strcasecmp $substr $substrBytes ' +
    '$substrCP $subtract $sum $switch $tan $tanh $text $toBool $toDate $toDecimal $toDouble ' +
    '$toHashedIndexKey $toInt $toLong $toLower $toObjectId $toString $toUUID $toUpper $top $topN ' +
    '$trim $trunc $tsIncrement $tsSecond $type $unionWith $unset $unsetField $unwind $vectorSearch ' +
    '$week $where $year $zip '
  ).trim().split(' ');

  it('are never reported', () => {
    expect(REAL.length).toBeGreaterThan(250);
    expect(check(`db.c.aggregate([${REAL.map((name) => `{ ${name}: 1 }`).join(', ')}])`)).toEqual([]);
  });
});

describe('checkScript: cost', () => {
  // About 9,500 lines are parsed across the three cases. On the CI runner under
  // --coverage that takes 3 to 5.5 s, past the unit project's 5 s default, so
  // the ratio below is what this test checks, not the wall time.
  it('grows with the source, not with its square', { timeout: 30_000 }, () => {
    const time = (source: string): number => {
      const start = performance.now();
      checkScript(source);
      return performance.now() - start;
    };
    for (const line of ['db.c.fnd({ $gtt: 1 });\n', '.limit(1)', '+1']) {
      const start = line.startsWith('db') ? '' : line === '+1' ? '1' : 'db.c.find()';
      time(start + line.repeat(500));
      const small = time(start + line.repeat(1000));
      const large = time(start + line.repeat(8000));
      // Eight times the source; a square would be sixty-four times.
      expect(large, line).toBeLessThan(small * 40 + 100);
    }
  });

  it('a long run of spaces after a shell word does not hold the editor up', () => {
    const start = performance.now();
    expect(checkScript(`use a${' '.repeat(100_000)}x`)).toHaveLength(1);
    // A quadratic match takes seconds here.
    expect(performance.now() - start).toBeLessThan(500);
  });
});

describe('the helpers under it', () => {
  it('nearestName', () => {
    expect(nearestName('fnd', ['drop', 'find', 'findOne'])).toBe('find');
    expect(nearestName('fidn', ['find'])).toBeNull();
    expect(nearestName('getIndxs', ['getIndexes'])).toBe('getIndexes');
    expect(nearestName('counts', ['count', 'countx'])).toBe('count');
    expect(nearestName('abc', [])).toBeNull();
  });

  it('syntaxErrorOf', () => {
    expect(syntaxErrorOf('1 + 1; await x; return 2')).toBeNull();
    expect(syntaxErrorOf('a b')).toEqual({ message: 'Unexpected token', pos: 2 });
  });

  it('topLevelUses', () => {
    expect(topLevelUses('1')).toEqual([]);
    expect(topLevelUses('a b')).toBeNull();
    expect(topLevelUses('1;\nif (x) { await y }')).toEqual([{ kind: 'await', from: 12, to: 17, line: 2 }]);
    expect(topLevelUses('for (const a of b) c')).toEqual([]);
    expect(topLevelUses('class A { async m() { await x } }; () => { return 1 }')).toEqual([]);
  });
});
