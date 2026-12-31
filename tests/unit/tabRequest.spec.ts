import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  _resetTabRequestsForTests,
  consumeTabRequest,
  tabRequested,
  requestTab,
  subscribeTabRequests,
  requestFilter,
  peekFilterRequest,
  takeFilterRequest,
  requestSavedRename,
  peekSavedRename,
  consumeSavedRename,
} from '../../src/pages/Workspace/tabRequest';

afterEach(() => _resetTabRequestsForTests());

describe('tab requests', () => {
  it('keeps each kind apart: a request of one kind is not another, nor consumed by it', () => {
    requestTab('export', 't1');
    requestTab('explain', 't2');
    requestTab('runPipeline', 't3');
    expect(tabRequested('explain', 't1')).toBe(false);
    expect(tabRequested('runPipeline', 't2')).toBe(false);
    consumeTabRequest('explain', 't1');
    expect(tabRequested('export', 't1')).toBe(true);
    consumeTabRequest('export', 't1');
    expect(tabRequested('explain', 't2')).toBe(true);
    expect(tabRequested('runPipeline', 't3')).toBe(true);
  });

  it('resets every kind for tests', () => {
    requestTab('explain', 't1');
    requestTab('runPipeline', 't1');
    _resetTabRequestsForTests();
    expect(tabRequested('explain', 't1')).toBe(false);
    expect(tabRequested('runPipeline', 't1')).toBe(false);
  });

  it('holds one request, for one tab, until that tab consumes it', () => {
    expect(tabRequested('export', 't1')).toBe(false);
    requestTab('export', 't1');
    expect(tabRequested('export', 't1')).toBe(true);
    expect(tabRequested('export', 't2')).toBe(false);
    consumeTabRequest('export', 't2');
    expect(tabRequested('export', 't1')).toBe(true);
    consumeTabRequest('export', 't1');
    expect(tabRequested('export', 't1')).toBe(false);
  });

  it('replaces an older request with a newer one', () => {
    requestTab('export', 't1');
    requestTab('export', 't2');
    expect(tabRequested('export', 't1')).toBe(false);
    expect(tabRequested('export', 't2')).toBe(true);
  });

  it('notifies subscribers on a request, until they unsubscribe', () => {
    const cb = vi.fn();
    const off = subscribeTabRequests(cb);
    requestTab('export', 't1');
    expect(cb).toHaveBeenCalledTimes(1);
    off();
    requestTab('export', 't1');
    expect(cb).toHaveBeenCalledTimes(1);
  });

  it('resets for tests', () => {
    requestTab('export', 't1');
    _resetTabRequestsForTests();
    expect(tabRequested('export', 't1')).toBe(false);
  });
});

describe('filter requests', () => {
  const node = { kind: 'cond' as const, field: 'status', op: '$eq' as const, valType: 'string' as const, value: '' };

  it('waits for its tab, which takes it once', () => {
    expect(peekFilterRequest('t1')).toBeNull();
    expect(takeFilterRequest('t1')).toBeNull();
    const cb = vi.fn();
    const off = subscribeTabRequests(cb);
    requestFilter('t1', { node, focus: 'value' });
    off();
    expect(cb).toHaveBeenCalledTimes(1);
    expect(tabRequested('filter', 't1')).toBe(true);
    expect(peekFilterRequest('t2')).toBeNull();
    expect(takeFilterRequest('t2')).toBeNull();
    expect(peekFilterRequest('t1')).toEqual({ node, focus: 'value' });
    expect(takeFilterRequest('t1')).toEqual({ node, focus: 'value' });
    expect(tabRequested('filter', 't1')).toBe(false);
    expect(peekFilterRequest('t1')).toBeNull();
    expect(takeFilterRequest('t1')).toBeNull();
  });

  it('a newer request replaces an older one, and a new request is a new object', () => {
    requestFilter('t1', { node: null, focus: 'field' });
    const first = peekFilterRequest('t1');
    requestFilter('t1', { node: null, focus: 'field' });
    expect(peekFilterRequest('t1')).not.toBe(first);
    requestFilter('t2', { node, focus: 'field' });
    expect(peekFilterRequest('t1')).toBeNull();
    expect(takeFilterRequest('t2')).toEqual({ node, focus: 'field' });
  });

  it('resets for tests', () => {
    requestFilter('t1', { node, focus: 'field' });
    _resetTabRequestsForTests();
    expect(peekFilterRequest('t1')).toBeNull();
  });
});

describe('saved-entry rename requests', () => {
  it('waits for its tab until that tab consumes it', () => {
    const cb = vi.fn();
    const off = subscribeTabRequests(cb);
    requestSavedRename('t1', 's1');
    off();
    expect(cb).toHaveBeenCalledTimes(1);
    expect(tabRequested('renameSaved', 't1')).toBe(true);
    expect(peekSavedRename('t2')).toBeNull();
    consumeSavedRename('t2');
    expect(peekSavedRename('t1')).toBe('s1');
    consumeSavedRename('t1');
    expect(tabRequested('renameSaved', 't1')).toBe(false);
    expect(peekSavedRename('t1')).toBeNull();
  });

  it('a consume from another tab leaves the saved entry to rename in place', () => {
    requestSavedRename('t1', 's1');
    consumeSavedRename('t2');
    requestTab('renameSaved', 't2');
    expect(peekSavedRename('t2')).toBe('s1');
    consumeSavedRename('t2');
    requestTab('renameSaved', 't2');
    expect(peekSavedRename('t2')).toBeNull();
  });
});
