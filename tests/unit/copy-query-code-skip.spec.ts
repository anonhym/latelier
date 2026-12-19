// The code a Copy writes is the page on screen, so the Skip option is in it.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { DEFAULT_COLLECTION_TAB_STATE } from '@shared/defaults';
import type { CollectionTabState } from '@shared/types';

const copied = vi.hoisted(() => ({ text: null as string | null }));
vi.mock('../../src/utils/clipboard', () => ({
  copyToClipboard: async (text: string) => {
    copied.text = text;
  },
}));
vi.mock('../../src/theme/notifications', () => ({ notify: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));

import { copyQueryAsCode } from '../../src/pages/Workspace/copyQueryCode';

const state = (over: Partial<CollectionTabState> & { skip?: string; limit?: string } = {}): CollectionTabState => ({
  ...DEFAULT_COLLECTION_TAB_STATE,
  queryRaw: '{"a":1}',
  ...over,
  builder: { ...DEFAULT_COLLECTION_TAB_STATE.builder, skip: over.skip, limit: over.limit ?? '' },
});

beforeEach(() => {
  copied.text = null;
});

describe('copyQueryAsCode with a Skip option', () => {
  it('starts at the skip on the first page and adds the pager\'s pages to it', () => {
    copyQueryAsCode('mongosh', state({ skip: '30' }), 'orders');
    expect(copied.text).toContain('.skip(30)');
    copyQueryAsCode('mongosh', state({ skip: '30', page: 2, pageSize: 50 }), 'orders');
    expect(copied.text).toContain('.skip(130)');
  });

  it('counts a limit from the skip, so the last page is cut by the pages alone', () => {
    copyQueryAsCode('mongosh', state({ skip: '30', limit: '120', page: 2, pageSize: 50 }), 'orders');
    expect(copied.text).toContain('.skip(130)');
    expect(copied.text).toContain('.limit(20)');
  });
});
