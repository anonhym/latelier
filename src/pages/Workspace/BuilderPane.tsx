import React, { memo } from 'react';
import { Button, Menu } from '@mantine/core';
import { confirmDestructive } from '../../utils/confirm';
import { themeVars } from '../../theme/themeVars';
import { I } from '../../icons';
import { notify } from '../../theme/notifications';
import { emptyBuilder } from './builder';
import type { SuggestionContext } from '../../features/fieldSuggestions/types';
import type { BuilderState, Stage } from '@shared/types';
import { useCollectionWorkspace } from './context';
import { PasteWarningStrip } from './PasteWarningStrip';
import { liveValidity } from '../../utils/shellSyntax';
import { builderToStages } from './builderToPipeline';
import { CODE_LANGS, type CodeLang } from '../../utils/driverCode';
import { copyQueryAsCode } from './copyQueryCode';
import { FilterDrawer } from './QueryBuilder/FilterDrawer';

interface BuilderPaneProps {
  /** Opens this query, as stages, in the collection's Aggregation view. */
  onOpenAsPipeline: (stages: Stage[]) => void;
  /**
   * Counts the loads that replaced the query wholesale — Reset here, a Saved
   * or History load from the Filter Bar row. Owned by the parent, which
   * counts both.
   */
  loadGen: number;
  /** Called after a Reset, alongside its patch. */
  onLoaded: () => void;
}

function BuilderPaneInner({
  onOpenAsPipeline,
  loadGen,
  onLoaded,
}: BuilderPaneProps) {
  const T = themeVars;
  const { state, actions, meta } = useCollectionWorkspace();
  const { connectionId, dbName, collection } = meta;
  const onPatch = actions.patch;

  // `loadGen` is bumped on Reset / Saved-run / Recent-run — the external-edit
  // triggers of §5.3 that may (coincidentally) write the same `queryRaw` text
  // the drawer already holds, which the drawer's own text-diff reconcile
  // can't detect. Folded into FilterDrawer's `key` (with the tab id, §5.6) so
  // these always force a fresh seed + drop any pending rows, the same as a
  // genuine text change would.

  // X14 §11 — the drawer reads the bar's text as the Shell Syntax transform
  // would leave it. Uncommitted `{status: 'shipped'}` is a filter the app
  // runs, so the tree shows its conditions instead of freezing on the last
  // valid one; text the transform refuses still freezes it. The repair
  // commits on blur, to this same text, so the drawer sees no second change.
  const liveQueryRaw = React.useMemo(() => liveValidity(state.queryRaw).text, [state.queryRaw]);

  const suggestionContext = React.useMemo<SuggestionContext | null>(() => {
    if (!connectionId || !dbName || !collection) return null;
    return {
      connectionId,
      dbName,
      collection,
      recentDocs: state.lastRun?.documents,
    };
  }, [connectionId, dbName, collection, state.lastRun?.documents]);

  const handleCopyCode = (lang: CodeLang) => copyQueryAsCode(lang, state, collection);

  const handleOpenAsPipeline = () => {
    const result = builderToStages(state);
    if (!result.ok) {
      notify.error(`Nothing opened — ${result.problem}`);
      return;
    }
    onOpenAsPipeline(result.stages);
  };

  // Reset sits in the footer beside Save and can discard a tree that
  // represents arbitrarily much work, so it goes through a confirm rather
  // than wiping the whole tree and `queryRaw` on one click with no recovery.
  // The tree's own Undo can't stand in for it: Reset remounts the drawer, and
  // the history lives and dies with the mount.
  // `confirmDestructive` is the one confirm the app has, not a fourth
  // hand-rolled dialog.
  const handleReset = () => {
    // Reset empties the find options too, so a tab carrying a collation
    // doesn't silently lose it: name whichever are set.
    const setOptions = (['skip', 'collation', 'hint', 'maxTimeMS', 'readPreference'] as const).filter(
      (k) => (state.builder[k] ?? '').trim() !== '',
    );
    void confirmDestructive({
      title: 'Reset this query?',
      body: (
        <span style={{ fontSize: T.fsSm, color: T.textMuted, lineHeight: 1.5 }}>
          This clears the filter — every condition, group and raw clause — back
          to <code>{'{}'}</code>, along with the sort, limit and projection
          {setOptions.length > 0 && <>, and the {setOptions.join(', ')} you set</>}.
          It cannot be undone.
        </span>
      ),
      confirmLabel: 'Reset',
    }).then((proceed) => {
      if (!proceed) return;
      const empty: BuilderState = emptyBuilder();
      onPatch({ builder: empty, queryRaw: '{}', filterDraft: undefined });
      onLoaded();
    });
  };

  return (
    <div
      data-testid="builder-pane"
      style={{
        width: '100%',
        height: '100%',
        borderLeft: `1px solid ${T.border}`,
        background: T.surface,
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
        position: 'relative',
      }}
    >
      {/* The Inspector's Filter tab (W05 §9.7): its header and tab switch are
          the Inspector's, so this pane is the body and the footer only. */}
      <div
        style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}
      >
        <FilterDrawer
          key={`${meta.tabId}:${loadGen}`}
          queryRaw={liveQueryRaw}
          filterDraft={state.filterDraft}
          onCommit={onPatch}
          suggestionContext={suggestionContext}
        />

        <PasteWarningStrip tabId={meta.tabId} connectionId={meta.connectionId} surfaces={['builder']} />

        {/* Pinned bottom row: Reset / Copy code / Open as pipeline, three
            actions on the whole query. Save lived here too until the QueryBar
            toolbar Save (always visible, next to Run/History) made this one a
            duplicate; `saved.create`'s hint anchor moved with it. `SavedStrip`,
            a preview of the Saved tab one click away, is gone for the same
            reason.

            Each button keeps its natural width and the row wraps, so the
            height depends on the pane's width alone and no label clips. */}
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: themeVars.gapXs,
            boxSizing: 'border-box',
            padding: '10px',
            borderTop: `1px solid ${T.border}`,
            flexShrink: 0,
          }}
        >
          <Button variant="default" size="compact-xs" onClick={handleReset}>
            Reset
          </Button>
          <Menu position="top-start" shadow="md">
            <Menu.Target>
              <Button variant="default" size="compact-xs" rightSection={I.chevD}>
                Copy code
              </Button>
            </Menu.Target>
            <Menu.Dropdown>
              {CODE_LANGS.map(({ lang, label }) => (
                <Menu.Item key={lang} onClick={() => handleCopyCode(lang)}>
                  {label}
                </Menu.Item>
              ))}
            </Menu.Dropdown>
          </Menu>
          <Button variant="default" size="compact-xs" onClick={handleOpenAsPipeline}>
            Open as pipeline
          </Button>
        </div>
      </div>
    </div>
  );
}

// Memoized so unrelated Workspace re-renders (loading toggle, drawer
// state) don't re-render the builder. Effective while `state` keeps the
// same reference; callbacks are stabilized on the Workspace side.
export const BuilderPane = memo(BuilderPaneInner);
