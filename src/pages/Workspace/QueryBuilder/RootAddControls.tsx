import { Button, Menu } from '@mantine/core';
import { I } from '../../../icons';
import { FILTER_TEMPLATES, type FilterTemplate } from '../filterTemplates';

/**
 * The root's add controls. The common add is one labelled click; the rarer
 * ones share a menu, starters included, so they stay reachable once the empty
 * state has gone. Nested groups keep their three icon buttons, where the width
 * for a label isn't there.
 */
export function RootAddControls({
  disabled,
  onAddCondition,
  onAddGroup,
  onAddRaw,
  onAddTemplate,
}: {
  disabled: boolean;
  onAddCondition: () => void;
  onAddGroup: () => void;
  onAddRaw: () => void;
  onAddTemplate: (tpl: FilterTemplate) => void;
}) {
  return (
    <Button.Group>
      <Button
        variant="default"
        size="compact-xs"
        leftSection={I.plus}
        px={5}
        styles={{ section: { marginInlineEnd: 3 } }}
        disabled={disabled}
        onClick={onAddCondition}
        aria-label="Add condition"
      >
        Condition
      </Button>
      <Menu position="bottom-start" shadow="md" width={210}>
        <Menu.Target>
          <Button
            variant="default"
            size="compact-xs"
            disabled={disabled}
            aria-label="More ways to add"
            px={4}
          >
            {I.chevD}
          </Button>
        </Menu.Target>
        <Menu.Dropdown>
          <Menu.Item leftSection={I.group} onClick={onAddGroup}>
            Add group
          </Menu.Item>
          <Menu.Item leftSection={I.code} onClick={onAddRaw}>
            Add raw clause
          </Menu.Item>
          <Menu.Divider />
          <Menu.Label>Starters</Menu.Label>
          {FILTER_TEMPLATES.map((tpl) => (
            <Menu.Item key={tpl.id} onClick={() => onAddTemplate(tpl)}>
              {tpl.label}
            </Menu.Item>
          ))}
        </Menu.Dropdown>
      </Menu>
    </Button.Group>
  );
}
