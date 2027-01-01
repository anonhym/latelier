import { describe, it, expect } from 'vitest';
import { DRAGGED_FIELD_MIME, DRAGGED_FIELDS_MIME, parseDragged } from '../../src/pages/Workspace/builder';

const from = (data: Record<string, string>) => parseDragged((mime) => data[mime] ?? '');

describe('parseDragged', () => {
  it('reads one field and several', () => {
    expect(DRAGGED_FIELDS_MIME).toBe('application/x-atelier-fields');
    expect(from({ [DRAGGED_FIELD_MIME]: '{"field":"a","value":1}' })).toEqual([{ field: 'a', value: 1 }]);
    expect(from({ [DRAGGED_FIELDS_MIME]: '[{"field":"a","value":1},{"field":"","value":null}]' })).toEqual([
      { field: 'a', value: 1 },
      { field: '', value: null },
    ]);
  });

  it.each([
    ['no payload', {}],
    ['text that is not JSON', { [DRAGGED_FIELD_MIME]: '{oops' }],
    ['null', { [DRAGGED_FIELD_MIME]: 'null' }],
    ['a field with no value', { [DRAGGED_FIELD_MIME]: '{"field":"a"}' }],
    ['a name that is not text', { [DRAGGED_FIELD_MIME]: '{"field":1,"value":1}' }],
    ['several that are not a list', { [DRAGGED_FIELDS_MIME]: '{"field":"a","value":1}' }],
    ['several with one that is not a field', { [DRAGGED_FIELDS_MIME]: '[{"field":"a","value":1},null]' }],
  ])('refuses %s', (_what, data) => {
    expect(from(data)).toEqual([]);
  });
});
