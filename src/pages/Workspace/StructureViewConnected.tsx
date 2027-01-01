import React from 'react';
import type { FilterNode } from '@shared/types';
import { StructureView } from './StructureView';
import { useCollectionWorkspace } from './context';
import { existsNode } from './literalField';
import { useAddToFilter } from './views/useAddToFilter';

type Props = Omit<React.ComponentProps<typeof StructureView>, 'onFilterField' | 'onFilterValue'>;

/**
 * `StructureView` inside the collection workspace: wires the schema row menu's
 * "Filter by this field" and an opened row's "Filter by this value" to the same add-to-filter path the result views use.
 * Kept apart so `StructureView` stays renderable without the provider.
 */
export function StructureViewConnected(props: Props) {
  const { state, actions } = useCollectionWorkspace();
  const addToFilter = useAddToFilter({ state, actions });
  // The condition is `field: { $exists: true }`: a field row carries no value to match.
  // The builder and filter bar only exist on Documents, so go there first: the
  // result is visible, and the "filter drawer is open" prompt concerns a drawer the user can see.
  const openDocuments = actions.openDocuments;
  const onFilterField = React.useCallback(
    (path: string, segmentations?: string[][]) => {
      openDocuments?.();
      void addToFilter(existsNode(path, segmentations));
    },
    [addToFilter, openDocuments],
  );
  const onFilterValue = React.useCallback(
    (node: FilterNode) => {
      openDocuments?.();
      void addToFilter(node);
    },
    [addToFilter, openDocuments],
  );
  return <StructureView {...props} onFilterField={onFilterField} onFilterValue={onFilterValue} />;
}
