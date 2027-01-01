import React, { memo } from 'react';
import type { SuggestionContext } from '../../features/fieldSuggestions/types';
import type { SavedQuerySummary } from '@shared/types';
import { FilterBarActions, FilterBarDivider, FilterBarGroupDivider, FilterBarRow } from './QueryEditor/BarLayout';
import { BuilderButton } from './QueryEditor/BuilderButton';
import { ExpandedOptions } from './QueryEditor/ExpandedOptions';
import { FilterField } from './QueryEditor/FilterField';
import { OptionPills } from './QueryEditor/OptionPills';
import { QueryEditorRoot } from './QueryEditor/QueryEditorRoot';
import { QueryNotices } from './QueryEditor/QueryNotices';
import { QueryStrips } from './QueryEditor/QueryStrips';
import { PageResetHint, RunButton, RunningBar } from './QueryEditor/RunControls';
import { SavedQueries } from './QueryEditor/SavedQueries';

interface QueryBarProps {
  suggestionContext: SuggestionContext | null;
  /**
   * Receives the Documents view's ⌘/Ctrl+Enter action. The key is
   * bound once, on `PanelBody`'s panel group, so it reaches every focus in
   * the view (a result row after a drag into the drawer, sort, limit);
   * what it does lives here, beside the drafts it has to flush first.
   */
  runShortcutRef?: React.Ref<() => void>;
  /** Bumped after a save, so an open Saved list re-fetches. */
  savedRefreshKey?: number;
  /** Called after a Saved or History load replaced the query wholesale. */
  onLoaded?: () => void;
  /** Opens a saved aggregation or script as its own tab. */
  onOpenInTab?: (saved: SavedQuerySummary) => void;
  /** Called once the Saved list has renamed one of its entries. */
  onSavedRenamed?: (saved: SavedQuerySummary, name: string) => void;
  /** Called once the Saved list has deleted one of its entries. */
  onSavedDeleted?: (saved: SavedQuerySummary) => void;
  /** Whether the Query Builder is open; with `onToggleBuilder`, draws the row's Builder button. */
  builderOpen?: boolean;
  onToggleBuilder?: () => void;
}

function QueryBarInner({
  suggestionContext,
  runShortcutRef,
  savedRefreshKey,
  onLoaded,
  onOpenInTab,
  onSavedRenamed,
  onSavedDeleted,
  builderOpen = false,
  onToggleBuilder,
}: QueryBarProps) {
  return (
    <QueryEditorRoot suggestionContext={suggestionContext} runShortcutRef={runShortcutRef}>
      <FilterBarRow>
        <FilterField />
        <OptionPills />
        <FilterBarGroupDivider />
        <FilterBarActions>
          {onToggleBuilder && <BuilderButton builderOpen={builderOpen} onToggleBuilder={onToggleBuilder} />}
          <SavedQueries
            savedRefreshKey={savedRefreshKey}
            onLoaded={onLoaded}
            onOpenInTab={onOpenInTab}
            onSavedRenamed={onSavedRenamed}
            onSavedDeleted={onSavedDeleted}
          />
          <FilterBarDivider />
          <PageResetHint />
          <RunButton />
        </FilterBarActions>
        <RunningBar />
      </FilterBarRow>
      <QueryNotices />
      <ExpandedOptions />
      <QueryStrips />
    </QueryEditorRoot>
  );
}

export const QueryBar = memo(QueryBarInner);
