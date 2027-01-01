import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, fireEvent, screen, emptyWorkspaceActions, emptyWorkspaceMeta } from '../helpers/render';
import { CollectionWorkspaceProvider } from '../../src/pages/Workspace/CollectionWorkspaceProvider';
import { FilterBarRow } from '../../src/pages/Workspace/QueryEditor/BarLayout';
import { FilterField } from '../../src/pages/Workspace/QueryEditor/FilterField';
import { QueryEditorRoot } from '../../src/pages/Workspace/QueryEditor/QueryEditorRoot';
import { QueryNotices } from '../../src/pages/Workspace/QueryEditor/QueryNotices';
import { RunButton } from '../../src/pages/Workspace/QueryEditor/RunControls';
import type { CollectionWorkspaceActions } from '../../src/pages/Workspace/context';
import type { CollectionTabState } from '@shared/types';

const initial: CollectionTabState = {
  view: 'Tree',
  builder: { projection: [], sort: '', limit: '' },
  queryRaw: '{}',
  page: 0,
  pageSize: 50,
  activeBuilderTab: 'Builder',
};

/** A consumer's own composition: the filter, Run and the strip, nothing else. */
function Subset({ actions }: { actions: CollectionWorkspaceActions }) {
  const [state, setState] = React.useState(initial);
  const live = React.useMemo<CollectionWorkspaceActions>(
    () => ({ ...actions, patch: (patch) => setState((prev) => ({ ...prev, ...patch })) }),
    [actions],
  );
  return (
    <CollectionWorkspaceProvider state={state} actions={live} meta={emptyWorkspaceMeta()}>
      <QueryEditorRoot suggestionContext={null}>
        <FilterBarRow>
          <FilterField />
          <RunButton />
        </FilterBarRow>
        <QueryNotices />
      </QueryEditorRoot>
    </CollectionWorkspaceProvider>
  );
}

describe('QueryEditor slots on their own', () => {
  it('runs the typed filter through the same repair as the whole bar', () => {
    const actions = emptyWorkspaceActions();
    render(<Subset actions={actions} />);

    fireEvent.change(screen.getByTestId('query-bar-input'), { target: { value: "{status: 'shipped'}" } });
    fireEvent.click(screen.getByTestId('query-run-btn'));

    expect(actions.run).toHaveBeenCalledWith(expect.objectContaining({ queryRaw: '{"status": "shipped"}' }));
    expect(screen.queryByTestId('query-bar-options')).toBeNull();
    expect(screen.queryByTestId('query-bar-saved-btn')).toBeNull();
  });

  it('raises the strip under a filter that cannot run', () => {
    render(<Subset actions={emptyWorkspaceActions()} />);
    const input = screen.getByTestId('query-bar-input');

    fireEvent.change(input, { target: { value: '{age:' } });
    fireEvent.blur(input);

    expect(screen.getByTestId('query-bar-strip').getAttribute('data-tone')).toBe('error');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect((screen.getByTestId('query-run-btn') as HTMLButtonElement).disabled).toBe(true);
  });
});
