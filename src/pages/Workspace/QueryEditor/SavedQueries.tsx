import React from 'react';
import { ActionIcon, Button, Popover, Tabs, Tooltip } from '@mantine/core';
import { I } from '../../../icons';
import { useCollectionWorkspace } from '../context';
import { modalIsOpen } from '../modalIsOpen';
import {
  consumeSavedRename,
  peekSavedRename,
  subscribeTabRequests,
} from '../tabRequest';
import { SavedTab } from '../views/SavedTab';
import { RecentTab } from '../views/RecentTab';
import { requestAgentsPage } from '../../../features/agents/agentsNav';
import { hydrateFindPayload, type LegacySavedFindPayload } from '../legacyBuilder';
import type { CollectionTabState, SavedPayload, SavedQuerySummary } from '@shared/types';
import { useQueryEditor } from './context';

/** The Queries popover's two lists; each workspace tab remembers the one it last showed (W05 §10.2). */
type QueriesTab = 'saved' | 'history';
const lastQueriesTab = new Map<string, QueriesTab>();

export interface SavedQueriesProps {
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
}

/**
 * `☆`: saving the current query; `Queries ▾`: the saved ones and the history,
 * one popover with two lists (W09 §12, W05 §10.2). This is the one Save button
 * in the Documents view, so `saved.create`'s hint anchor lives here.
 */
export function SavedQueries({
  savedRefreshKey,
  onLoaded,
  onOpenInTab,
  onSavedRenamed,
  onSavedDeleted,
}: SavedQueriesProps) {
  const { state, actions, meta } = useCollectionWorkspace();
  const { layout } = useQueryEditor();
  const onPatch = actions.patch;
  const onRun = actions.run;
  const onSave = actions.openSave;
  const builder = state.builder;

  // Saved and History share one popover, the row's only way to either (W05 §9.6,
  // §10.2). It opens on the list this workspace tab last showed.
  // Keyed by the tab it was opened on, as `openOption` is: a tab switch by
  // keyboard or palette must not leave it open over the other tab's lists.
  const [queriesOpenOn, setQueriesOpenOn] = React.useState<string | null>(null);
  const queriesOpen = queriesOpenOn === meta.tabId;
  const [queriesTab, setQueriesTab] = React.useState<QueriesTab>('saved');
  const showQueriesTab = (tab: QueriesTab) => {
    lastQueriesTab.set(meta.tabId, tab);
    setQueriesTab(tab);
  };
  const openQueries = () => {
    setQueriesTab(lastQueriesTab.get(meta.tabId) ?? 'saved');
    setQueriesOpenOn(meta.tabId);
  };
  // The palette's Rename… (X07 §13.12) lands in the Saved list's own input,
  // so the popover has to be on that list, not on the one last used.
  const renameRequest = React.useSyncExternalStore(subscribeTabRequests, () => peekSavedRename(meta.tabId));
  if (renameRequest !== null && (!queriesOpen || queriesTab !== 'saved')) {
    showQueriesTab('saved');
    setQueriesOpenOn(meta.tabId);
  }
  const closeQueries = () => {
    // A rename that was asked for and not started must not reopen the list.
    consumeSavedRename(meta.tabId);
    setQueriesOpenOn(null);
  };
  const loadFind = (payload: SavedPayload) => {
    if (payload.kind !== 'find') return;
    const patch = fillFind(payload as unknown as LegacySavedFindPayload);
    onRun(patch);
    onLoaded?.();
  };
  // An Agent's query (X30 §9): it fills the editor and never runs.
  const fillFind = (payload: LegacySavedFindPayload, extra: Partial<CollectionTabState> = {}) => {
    const patch = hydrateFindPayload(payload, builder);
    // The draft belongs to the filter being replaced: drop it with it.
    onPatch({ ...patch, filterDraft: undefined, ...extra });
    return patch;
  };

  return (
    <Popover
      opened={queriesOpen}
      onChange={(next) => (next ? openQueries() : !modalIsOpen() && closeQueries())}
      position="bottom-end"
      shadow="md"
      width={360}
      withinPortal
      closeOnEscape={false}
      returnFocus
    >
      <Button.Group>
        {layout.queriesIcon ? (
          <Tooltip label="Save" withArrow>
            <ActionIcon
              data-hint-anchor="saved.create"
              variant="default"
              size={22}
              onClick={onSave}
              aria-label="Save"
            >
              {I.save}
            </ActionIcon>
          </Tooltip>
        ) : (
          <Button
            data-hint-anchor="saved.create"
            variant="default"
            size="compact-xs"
            leftSection={I.save}
            onClick={onSave}
          >
            Save
          </Button>
        )}
        <Tooltip label="Saved queries and history" withArrow disabled={!layout.queriesIcon}>
          <Popover.Target>
            <Button
              variant="default"
              size="compact-xs"
              px={layout.queriesIcon ? 6 : undefined}
              h={layout.queriesIcon ? 22 : undefined}
              onClick={() => (queriesOpen ? closeQueries() : openQueries())}
              aria-label={layout.queriesIcon ? 'Saved queries and history' : undefined}
              data-testid="query-bar-saved-btn"
              rightSection={layout.queriesIcon ? undefined : I.chevD}
            >
              {layout.queriesIcon ? (
                <span aria-hidden="true" style={{ display: 'inline-flex', alignItems: 'center' }}>
                  {I.clock}
                  {I.chevD}
                </span>
              ) : (
                'Queries'
              )}
            </Button>
          </Popover.Target>
        </Tooltip>
      </Button.Group>
      <Popover.Dropdown
        p={0}
        onKeyDown={(e) => {
          if (e.key !== 'Escape' || e.defaultPrevented) return;
          e.stopPropagation();
          closeQueries();
        }}
      >
        <Tabs
          value={queriesTab}
          onChange={(next) => next && showQueriesTab(next as QueriesTab)}
          keepMounted={false}
        >
          <Tabs.List grow>
            <Tabs.Tab value="saved">Saved</Tabs.Tab>
            <Tabs.Tab value="history">History</Tabs.Tab>
          </Tabs.List>
          <Tabs.Panel value="saved">
            <SavedTab
              connectionId={meta.connectionId}
              dbName={meta.dbName}
              collection={meta.collection}
              refreshKey={savedRefreshKey}
              onRunHere={(saved) => {
                closeQueries();
                loadFind(saved.payload);
              }}
              onOpenInTab={(saved) => {
                closeQueries();
                onOpenInTab?.(saved);
              }}
              tabId={meta.tabId}
              onRenamed={onSavedRenamed}
              onDeleted={onSavedDeleted}
            />
          </Tabs.Panel>
          <Tabs.Panel value="history">
            <RecentTab
              connectionId={meta.connectionId}
              dbName={meta.dbName}
              collection={meta.collection}
              onRunHere={(recent) => {
                closeQueries();
                loadFind(recent.payload);
              }}
              onLoad={(payload) => {
                closeQueries();
                // Marked, so the tab never runs it by itself, now or after a relaunch.
                fillFind(payload, { agentSeeded: true });
                onLoaded?.();
              }}
              onAgentActivity={() => {
                closeQueries();
                requestAgentsPage({ kind: 'activity', connectionId: meta.connectionId, database: meta.dbName, collection: meta.collection });
              }}
              onAgentSession={(call) => {
                closeQueries();
                // Only a call with a session shows the link, so this is never null.
                requestAgentsPage({ kind: 'session', sessionId: call.sessionId!, agentName: call.tokenName, tokenId: call.tokenId });
              }}
            />
          </Tabs.Panel>
        </Tabs>
      </Popover.Dropdown>
    </Popover>
  );
}
