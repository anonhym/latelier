import { describe, expect, it } from 'vitest';
import type { ScriptTabState } from '@shared/types';
import { scriptPayload, scriptRename, scriptUnsaved, storedScript } from '../../src/state/savedScript';

const linked = (over: Partial<ScriptTabState> = {}): ScriptTabState => ({
  title: 'Nightly',
  source: '1',
  dbName: 'shop',
  maxTimeMs: 15_000,
  savedId: 's1',
  stored: { name: 'Nightly', source: '1', dbName: 'shop', maxTimeMs: 15_000 },
  ...over,
});

describe('scriptPayload', () => {
  it('takes the source, the trimmed database and the timeout, and nothing of a run', () => {
    const state = linked({ dbName: ' shop ', lastResult: { valueJson: '[1]', printBuffer: '', durationMs: 1 } });
    expect(scriptPayload(state)).toEqual({ kind: 'script', source: '1', dbName: 'shop', maxTimeMs: 15_000 });
  });

  it.each([undefined, '', '  '])('leaves a blank database (%j) out, and spells the default timeout', (dbName) => {
    expect(scriptPayload({ source: ' 1 ', dbName })).toStrictEqual({ kind: 'script', source: ' 1 ', maxTimeMs: 60_000 });
  });
});

describe('storedScript', () => {
  it('is what the tab is compared with after a save: the name and the content sent', () => {
    const payload = { kind: 'script', source: '2', dbName: 'crm', maxTimeMs: 5, description: 'd' } as const;
    expect(storedScript('N', payload)).toEqual({ name: 'N', source: '2', dbName: 'crm', maxTimeMs: 5 });
  });
});

describe('scriptRename', () => {
  it('is the trimmed title when it differs from the stored name', () => {
    expect(scriptRename(linked({ title: ' Weekly ' }))).toBe('Weekly');
    expect(scriptRename(linked({ title: ' Nightly ' }))).toBeUndefined();
    expect(scriptRename(linked({ title: '  ' }))).toBeUndefined();
    expect(scriptRename({ title: 'A' })).toBe('A');
  });
});

describe('scriptUnsaved', () => {
  it('is false while the tab matches what is stored, however the blanks are spelled', () => {
    expect(scriptUnsaved(linked())).toBe(false);
    expect(scriptUnsaved(linked({ dbName: ' ', maxTimeMs: undefined, stored: { name: 'Nightly', source: '1' } }))).toBe(false);
    expect(scriptUnsaved(linked({ maxTimeMs: 60_000, dbName: undefined, stored: { name: 'Nightly', source: '1', dbName: '' } }))).toBe(false);
    expect(scriptUnsaved(linked({ title: '' }))).toBe(false);
  });

  it.each<Partial<ScriptTabState>>([{ title: 'Weekly' }, { source: '1 ' }, { dbName: 'crm' }, { dbName: '' }, { maxTimeMs: 60_000 }])(
    'is true once the tab differs: %j',
    (over) => expect(scriptUnsaved(linked(over))).toBe(true),
  );

  it('is false for a tab that is not linked, whatever it holds', () => {
    expect(scriptUnsaved(linked({ savedId: undefined, source: '2' }))).toBe(false);
    expect(scriptUnsaved(linked({ stored: undefined, source: '2' }))).toBe(false);
    expect(scriptUnsaved({ title: 'Script 1', source: '2' })).toBe(false);
  });
});
