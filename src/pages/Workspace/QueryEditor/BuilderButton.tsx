import { ActionIcon, Button, Tooltip } from '@mantine/core';
import { I } from '../../../icons';
import { formatShortcut } from '../../../commands/shortcutLabel';
import { isMacRenderer } from '../../../utils/platform';
import { useQueryEditor } from './context';

/** Opens and closes the Query Builder. Labelled while Save and Queries are: an
    unlabelled filter icon went unnoticed as the way to open the builder. */
export function BuilderButton({
  builderOpen,
  onToggleBuilder,
}: {
  builderOpen: boolean;
  onToggleBuilder: () => void;
}) {
  const { layout } = useQueryEditor();
  const builderShortcut = formatShortcut('⌘⇧B', isMacRenderer());

  return (
    <Tooltip label={`Builder (${builderShortcut})`} withArrow>
      {layout.queriesIcon ? (
        <ActionIcon
          variant={builderOpen ? 'light' : 'default'}
          size={22}
          onClick={onToggleBuilder}
          aria-label={`Builder (${builderShortcut})`}
          aria-pressed={builderOpen}
          data-builder-toggle
        >
          {I.filter}
        </ActionIcon>
      ) : (
        <Button
          variant={builderOpen ? 'light' : 'default'}
          size="compact-xs"
          leftSection={I.filter}
          onClick={onToggleBuilder}
          aria-label={`Builder (${builderShortcut})`}
          aria-pressed={builderOpen}
          data-builder-toggle
        >
          Builder
        </Button>
      )}
    </Tooltip>
  );
}
