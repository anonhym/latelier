import { Button, Menu, Tooltip, VisuallyHidden } from '@mantine/core';
import { RUN_LABEL } from '../runLabel';
import { themeVars } from '../../../theme/themeVars';
import { I } from '../../../icons';
import { findProblem, resultQueryKey } from '../builder';
import { runLabel, stripText } from '../optionPills';
import { useCollectionWorkspace } from '../context';
import { formatShortcut } from '../../../commands/shortcutLabel';
import { CODE_LANGS } from '../../../utils/driverCode';
import { isMacRenderer } from '../../../utils/platform';
import type { ExplainVerbosity } from '@shared/types';
import { useQueryEditor } from './context';

// W07 §3's rule, said beside Run before it applies.
const PAGE_RESET_HINT = 'Will jump to page 1 on run';

/** The Run menu's explain items: the verbosity names read as jargon (W05 §9.5). */
const EXPLAIN_ITEMS: ReadonlyArray<{ verbosity: ExplainVerbosity; label: string }> = [
  { verbosity: 'queryPlanner', label: 'Explain plan' },
  { verbosity: 'executionStats', label: 'Explain with execution stats' },
  { verbosity: 'allPlansExecution', label: 'Explain all plans' },
];

/** W07 §3: the sentence is an icon at every width, its words a tooltip and,
    for a screen reader, text. */
export function PageResetHint() {
  const T = themeVars;
  const { state } = useCollectionWorkspace();
  // W07 §3: the runner's own rule for leaving this page, said ahead of the Run.
  const willResetPage =
    state.page > 0 &&
    findProblem(state) === null &&
    state.lastRunQueryKey !== undefined &&
    resultQueryKey(state) !== state.lastRunQueryKey;
  if (!willResetPage) return null;

  return (
    <Tooltip label={PAGE_RESET_HINT} withArrow>
      <span data-testid="page-reset-hint" style={{ display: 'inline-flex', color: T.textMuted }}>
        <span aria-hidden="true" style={{ display: 'inline-flex' }}>
          {I.chevLL}
        </span>
        <VisuallyHidden>{PAGE_RESET_HINT}</VisuallyHidden>
      </span>
    </Tooltip>
  );
}

/** Run, or Cancel while a find is in flight, and the menu beside it. */
export function RunButton() {
  const { actions, meta } = useCollectionWorkspace();
  const { problem, canRun, runNow, onExplain, onCopyAs, layout } = useQueryEditor();
  const isLoading = meta.isLoading;
  const onCancel = actions.cancel;

  // Run is the row's, and the view's, only filled button.
  return (
    <Button.Group>
      {isLoading ? (
        <Tooltip label="Cancel" withArrow>
          <Button
            variant="outline"
            color="red"
            size="compact-xs"
            onClick={onCancel}
            data-testid="query-cancel-btn"
          >
            Cancel
          </Button>
        </Tooltip>
      ) : (
        <Tooltip label={problem ? stripText(problem) : RUN_LABEL} withArrow>
          <Button
            variant="filled"
            size="compact-xs"
            onClick={runNow}
            disabled={!canRun}
            data-testid="query-run-btn"
            data-hint-anchor="run.execute"
            leftSection={I.play}
            rightSection={
              problem === null && !layout.runCompact ? (
                <span aria-hidden="true" style={{ opacity: 0.75, fontWeight: 400 }}>
                  {formatShortcut('⌘↵', isMacRenderer())}
                </span>
              ) : undefined
            }
          >
            {runLabel(problem)}
          </Button>
        </Tooltip>
      )}
      <Menu position="bottom-end" shadow="md" width={230}>
        <Menu.Target>
          <Tooltip label="Run options" withArrow>
            <Button
              variant="filled"
              size="compact-xs"
              disabled={!canRun}
              aria-label="Run options"
              data-testid="query-run-options-btn"
              px={6}
            >
              {I.chevD}
            </Button>
          </Tooltip>
        </Menu.Target>
        <Menu.Dropdown>
          <Menu.Item leftSection={I.play} onClick={runNow}>
            Run
          </Menu.Item>
          <Menu.Divider />
          <Menu.Label>Explain</Menu.Label>
          {EXPLAIN_ITEMS.map(({ verbosity, label }) => (
            <Menu.Item
              key={verbosity}
              leftSection={I.eye}
              disabled={!canRun}
              onClick={() => onExplain(verbosity)}
            >
              {label}
            </Menu.Item>
          ))}
          <Menu.Divider />
          <Menu.Label>Copy query as…</Menu.Label>
          {CODE_LANGS.map(({ lang, label }) => (
            <Menu.Item key={lang} leftSection={I.copy} disabled={!canRun} onClick={() => onCopyAs(lang)}>
              {label}
            </Menu.Item>
          ))}
        </Menu.Dropdown>
      </Menu>
    </Button.Group>
  );
}

/** W05 §9.5 — two pixels of motion under the row while a find is in
    flight. Laid over the row's edge, so starting one moves nothing. */
export function RunningBar() {
  const { meta } = useCollectionWorkspace();
  if (!meta.isLoading) return null;
  return (
    <div
      role="progressbar"
      aria-label="Query running"
      data-testid="query-running-bar"
      className="query-running-bar"
    />
  );
}
