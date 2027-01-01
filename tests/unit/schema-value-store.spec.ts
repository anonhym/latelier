// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import {
  dropSchemaValues,
  getSchemaValues,
  startSchemaSample,
  resetSchemaValues,
  retainSchemaValues,
  useSchemaValues,
} from '../../src/pages/Workspace/schemaValueStore';
import type { ConnectionRuntime } from '@shared/types';

let emit: (r: ConnectionRuntime) => void;
const off = vi.fn();
const onStatus = vi.fn((cb: (r: ConnectionRuntime) => void) => {
  emit = cb;
  return off;
});

function install() {
  Object.assign(window, { atelier: { mongo: { onStatus } } });
}

const values = new Map();
const put = (tabId: string, connectionId = 'c1', ranAt = 't1') => startSchemaSample(tabId, connectionId).keep(ranAt, values);

afterEach(() => {
  resetSchemaValues();
  vi.clearAllMocks();
});

describe('schema value store', () => {
  it('returns values only for the sample they came from', () => {
    install();
    put('a');
    expect(getSchemaValues('a', 't1')).toBe(values);
    expect(getSchemaValues('a', 't2')).toBeUndefined();
    expect(getSchemaValues('b', 't1')).toBeUndefined();
  });

  it('drops one tab, and every tab that is no longer open', () => {
    install();
    put('a');
    put('b');
    put('c');
    dropSchemaValues('a');
    retainSchemaValues(['b']);
    expect(getSchemaValues('a', 't1')).toBeUndefined();
    expect(getSchemaValues('b', 't1')).toBe(values);
    expect(getSchemaValues('c', 't1')).toBeUndefined();
  });

  it.each(['disconnected', 'error'] as const)('drops a Connection’s values when it is %s', (status) => {
    install();
    put('a', 'c1');
    put('b', 'c2');
    emit({ id: 'c1', status });
    expect(getSchemaValues('a', 't1')).toBeUndefined();
    expect(getSchemaValues('b', 't1')).toBe(values);
    expect(onStatus).toHaveBeenCalledTimes(1);
  });

  it('keeps them through any other status', () => {
    install();
    put('a');
    emit({ id: 'c1', status: 'connected' });
    expect(getSchemaValues('a', 't1')).toBe(values);
  });

  it.each([
    ['the tab was dropped', () => dropSchemaValues('a')],
    ['the tab closed', () => retainSchemaValues([])],
    ['the Connection went', () => emit({ id: 'c1', status: 'disconnected' })],
  ])('keeps nothing from a sample that answers after %s', (_, happens) => {
    install();
    const { keep } = startSchemaSample('a', 'c1');
    happens();
    keep('t1', values);
    expect(getSchemaValues('a', 't1')).toBeUndefined();
  });

  it('keeps only the newest sample of a tab, whichever answers last', () => {
    install();
    const older = startSchemaSample('a', 'c1');
    const newer = startSchemaSample('a', 'c1');
    expect(older.isNewest()).toBe(false);
    expect(newer.isNewest()).toBe(true);
    newer.keep('t2', values);
    older.keep('t1', values);
    expect(getSchemaValues('a', 't2')).toBe(values);
    expect(getSchemaValues('a', 't1')).toBeUndefined();
  });

  it('lets other tabs keep theirs when one Connection goes mid-sample', () => {
    install();
    const { keep } = startSchemaSample('b', 'c2');
    startSchemaSample('a', 'c1');
    emit({ id: 'c1', status: 'error' });
    keep('t1', values);
    expect(getSchemaValues('b', 't1')).toBe(values);
  });

  it('re-renders a reader when its values arrive and when they are dropped', () => {
    install();
    const { result, unmount } = renderHook(() => useSchemaValues('a', 't1'));
    expect(result.current).toBeUndefined();
    act(() => put('a'));
    expect(result.current).toBe(values);
    act(() => dropSchemaValues('a'));
    expect(result.current).toBeUndefined();
    unmount();
  });

  it('tells readers nothing when a drop removes no values, and stops telling one that left', () => {
    install();
    let renders = 0;
    const { unmount } = renderHook(() => {
      renders += 1;
      return useSchemaValues('a', 't1');
    });
    act(() => dropSchemaValues('nothing'));
    expect(renders).toBe(1);
    unmount();
    act(() => put('a'));
    expect(renders).toBe(1);
  });

  it('forgets its values, its samples in flight and its subscription on reset', () => {
    install();
    put('a');
    const { keep } = startSchemaSample('b', 'c1');
    resetSchemaValues();
    keep('t1', values);
    expect(off).toHaveBeenCalledTimes(1);
    expect(getSchemaValues('a', 't1')).toBeUndefined();
    expect(getSchemaValues('b', 't1')).toBeUndefined();
    put('a');
    expect(onStatus).toHaveBeenCalledTimes(2);
  });

  it('answers a tab never sampled, and resets a store never used', () => {
    expect(getSchemaValues('a', undefined)).toBeUndefined();
    expect(() => resetSchemaValues()).not.toThrow();
  });

  it('keeps one answer per sample', () => {
    install();
    const { keep } = startSchemaSample('a', 'c1');
    keep('t1', values);
    keep('t2', values);
    expect(getSchemaValues('a', 't1')).toBe(values);
  });
});
