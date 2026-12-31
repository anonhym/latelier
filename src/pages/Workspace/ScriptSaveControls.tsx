import React from 'react';
import { Button, Menu, Popover, Tooltip } from '@mantine/core';
import type { SavedQuerySummary } from '@shared/types';
import { I } from '../../icons';
import { themeVars } from '../../theme/themeVars';
import { formatShortcut } from '../../commands/shortcutLabel';
import { isMacRenderer } from '../../utils/platform';
import { modalIsOpen } from '../../utils/modalIsOpen';
import { consumeSavedRename, peekSavedRename, subscribeTabRequests } from './tabRequest';
import { SaveDialog } from './SaveDialog';
import { SavedTab } from './views/SavedTab';
import type { ScriptSave } from './useScriptSave';

/** What the Saved scripts list does to tabs, wherever it is opened from. */
export interface SavedScriptActions {
  open: (saved: SavedQuerySummary) => void;
  renamed: (saved: SavedQuerySummary, name: string) => void;
  deleted: (saved: SavedQuerySummary) => void;
}

interface Props {
  tabId: string;
  connectionId: string;
  save: ScriptSave;
  actions: SavedScriptActions;
}

/** The Script tab's Save, Save as… and Saved scripts (W20 §3.2, §3.3). */
export function ScriptSaveControls({ tabId, connectionId, save, actions }: Props) {
  const T = themeVars;
  // Keyed by the tab it was opened on: one instance serves every script tab.
  const [listOpenOn, setListOpenOn] = React.useState<string | null>(null);
  const listOpen = listOpenOn === tabId;
  // The palette's Rename… lands in the list's own input, so the list opens for it.
  const renameRequest = React.useSyncExternalStore(subscribeTabRequests, () => peekSavedRename(tabId));
  if (renameRequest !== null && !listOpen) setListOpenOn(tabId);
  const closeList = () => {
    // A rename that was asked for and not started must not reopen the list.
    consumeSavedRename(tabId);
    setListOpenOn(null);
  };

  return (
    <>
      {save.unsaved && (
        <Tooltip label="Unsaved changes" withArrow>
          <span
            role="img"
            aria-label="Unsaved changes"
            style={{ width: 6, height: 6, borderRadius: '50%', background: T.accent, flexShrink: 0 }}
          />
        </Tooltip>
      )}
      <Button.Group style={{ flexShrink: 0 }}>
        <Tooltip label={`Save (${formatShortcut('⌘S', isMacRenderer())})`} withArrow>
          <Button
            variant="default"
            size="compact-xs"
            leftSection={I.save}
            onClick={save.save}
            disabled={!save.canSave}
            data-testid="script-save-btn"
          >
            Save
          </Button>
        </Tooltip>
        <Menu position="bottom-end" shadow="md">
          <Menu.Target>
            <Button variant="default" size="compact-xs" px={4} aria-label="More save options">
              {I.chevD}
            </Button>
          </Menu.Target>
          <Menu.Dropdown>
            <Menu.Item onClick={save.saveAs} disabled={!save.canSaveAs}>
              Save as…
            </Menu.Item>
          </Menu.Dropdown>
        </Menu>
      </Button.Group>
      <Popover
        opened={listOpen}
        onChange={(next) => (next ? setListOpenOn(tabId) : !modalIsOpen() && closeList())}
        position="bottom-end"
        shadow="md"
        width={360}
        withinPortal
        closeOnEscape={false}
        returnFocus
      >
        <Popover.Target>
          <Button
            variant="default"
            size="compact-xs"
            rightSection={I.chevD}
            onClick={() => (listOpen ? closeList() : setListOpenOn(tabId))}
            style={{ flexShrink: 0 }}
          >
            Saved scripts
          </Button>
        </Popover.Target>
        <Popover.Dropdown
          p={0}
          mah={420}
          style={{ overflowY: 'auto' }}
          onKeyDown={(e) => {
            if (e.key !== 'Escape' || e.defaultPrevented) return;
            e.stopPropagation();
            closeList();
          }}
        >
          <SavedTab
            connectionId={connectionId}
            scripts
            tabId={tabId}
            onOpenInTab={(saved) => {
              closeList();
              actions.open(saved);
            }}
            onRenamed={actions.renamed}
            onDeleted={actions.deleted}
          />
        </Popover.Dropdown>
      </Popover>
      {save.dialog && <SaveDialog noun="script" placeholder="e.g. nightly cleanup" {...save.dialog} />}
    </>
  );
}
