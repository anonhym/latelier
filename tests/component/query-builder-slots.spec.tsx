import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, emptyWorkspaceActions, emptyWorkspaceMeta } from '../helpers/render';
import { installAtelierMock, uninstallAtelierMock } from '../helpers/atelierMock';
import { CollectionWorkspaceContext } from '../../src/pages/Workspace/context';
import { FilterDrawer } from '../../src/pages/Workspace/QueryBuilder/FilterDrawer';
import { RootAddControls } from '../../src/pages/Workspace/QueryBuilder/RootAddControls';
import type { CollectionTabState } from '@shared/types';

/** The builder's slots render on their own, without BuilderPane or a real provider (#303). */

beforeEach(() => {
  installAtelierMock({});
});
afterEach(() => {
  uninstallAtelierMock();
});

describe('Query Builder slots', () => {
  it('FilterDrawer edits the filter under a synthetic provider', () => {
    const onCommit = vi.fn();
    render(
      <CollectionWorkspaceContext.Provider
        value={{
          state: {} as CollectionTabState,
          actions: emptyWorkspaceActions(),
          meta: emptyWorkspaceMeta({ tabId: 'preview' }),
        }}
      >
        <FilterDrawer
          queryRaw='{"status":"shipped"}'
          filterDraft={undefined}
          onCommit={onCommit}
          suggestionContext={null}
        />
      </CollectionWorkspaceContext.Provider>,
    );

    fireEvent.click(screen.getByRole('checkbox', { name: 'Include condition status' }));

    expect(onCommit).toHaveBeenCalledWith(expect.objectContaining({ queryRaw: '{}' }));
  });

  it('RootAddControls needs no provider', () => {
    const onAddCondition = vi.fn();
    render(
      <RootAddControls
        disabled={false}
        onAddCondition={onAddCondition}
        onAddGroup={vi.fn()}
        onAddRaw={vi.fn()}
        onAddTemplate={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Add condition' }));

    expect(onAddCondition).toHaveBeenCalledTimes(1);
  });
});
