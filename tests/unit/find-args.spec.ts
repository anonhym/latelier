import { describe, it, expect } from 'vitest';
import { driverFindArgs } from '../../electron/script-runner/findArgs';
import { ValidationError } from '../../electron/errors';

const filter = { a: 1 };

describe('driverFindArgs', () => {
  it.each([
    ['nothing', [], [undefined]],
    ['a filter', [filter], [filter]],
    ['an undefined projection', [filter, undefined], [filter]],
    ['a null projection', [filter, null], [filter]],
    ['options without a projection', [filter, undefined, { limit: 1 }], [filter, { limit: 1 }]],
    ['a projection', [filter, { name: 1 }], [filter, { projection: { name: 1 } }]],
    ['an empty projection', [filter, {}], [filter, { projection: {} }]],
    ['a projection and options', [filter, { name: 1 }, { limit: 2 }], [filter, { limit: 2, projection: { name: 1 } }]],
    ['the second argument over a projection option', [filter, { a: 1 }, { projection: { b: 1 } }], [filter, { projection: { a: 1 } }]],
    ['an option name beside a field name', [filter, { limit: 20, name: 1 }], [filter, { projection: { limit: 20, name: 1 } }]],
    ['an option name when options are given', [filter, { limit: 20 }, {}], [filter, { projection: { limit: 20 } }]],
    ['something that is not an object, for the server to refuse', [filter, 'name'], [filter, { projection: 'name' }]],
  ])('passes %s through with no notice', (_what, given, args) => {
    expect(driverFindArgs('find', given)).toEqual({ args });
  });

  it.each([
    'allowDiskUse', 'allowPartialResults', 'awaitData', 'batchSize', 'collation', 'comment', 'explain', 'hint', 'let',
    'limit', 'max', 'maxAwaitTimeMS', 'maxTimeMS', 'min', 'noCursorTimeout', 'projection', 'promoteBuffers',
    'promoteLongs', 'promoteValues', 'readConcern', 'readPreference', 'returnKey', 'session', 'showRecordId', 'signal',
    'singleBatch', 'skip', 'sort', 'tailable', 'timeout', 'timeoutMS',
  ])('refuses { %s: … } where the projection goes', (name) => {
    expect(() => driverFindArgs('find', [filter, { [name]: 20 }])).toThrow(
      new ValidationError(`find's second argument is the projection. Pass options third: find(filter, {}, { ${name}: … })`),
    );
  });

  it('names the method and every option, and refuses if only one value cannot be a flag', () => {
    expect(() => driverFindArgs('findOne', [filter, { limit: 1, sort: { a: 1 } }])).toThrow(
      "findOne's second argument is the projection. Pass options third: findOne(filter, {}, { limit: …, sort: … })",
    );
  });

  it.each([0, 1, true, false])('runs { limit: %s } as a projection, with a notice', (flag) => {
    expect(driverFindArgs('find', [filter, { limit: flag }])).toEqual({
      args: [filter, { projection: { limit: flag } }],
      notice: "NOTE: find's second argument is the projection. Pass options third: find(filter, {}, { limit: … })",
    });
  });
});
