import { Button, Menu } from '@mantine/core';
import { themeVars } from '../../../theme/themeVars';
import { I } from '../../../icons';
import { PILL_LOOK, splitPills, type OptionKey, type PillStatus } from '../optionPills';
import { useCollectionWorkspace } from '../context';
import { FieldsControl } from '../FieldsControl';
import { useQueryEditor } from './context';
import { PILL_HEIGHT } from './constants';
import { barGroupStyle } from './barStyles';
import { OptionEditor } from './OptionEditor';
import { OptionPopover } from './OptionPopover';

/** The query's options as pills: one attached group, or one folded `Options` pill. */
export function OptionPills() {
  const T = themeVars;
  const { state, actions } = useCollectionWorkspace();
  const {
    pills,
    pillOf,
    openKey,
    openPill,
    closePill,
    runNow,
    projection,
    projectControlled,
    setPillRef,
    setFoldedPillRef,
    sortDropProps,
    sortDropStyle,
    layout,
    folded,
  } = useQueryEditor();
  const onPatch = actions.patch;
  const expanded = state.optionsExpanded === true;
  const groupStyle = barGroupStyle(layout);
  const { row: rowPills, more: morePills } = splitPills(pills, openKey);

  const setCount = pills.filter((p) => p.status !== 'unset').length;
  // A field dropped on the folded pill sorts by it, as one dropped on the Sort pill does.
  // Project's status comes from its own control: a refused draft lives there,
  // not in the builder the pills are read from.
  const foldedPill = (projectStatus: PillStatus) => {
    const shown = pills.map((p) => (p.key === 'project' ? { ...p, status: projectStatus } : p));
    const foldedStatus = shown.some((p) => p.status === 'invalid') ? 'invalid' : setCount > 0 ? 'set' : 'unset';
    return (
    <span {...sortDropProps} style={{ display: 'inline-flex', borderRadius: T.rs, ...sortDropStyle }}>
      <Menu position="bottom-end" shadow="md" width={250}>
        <Menu.Target>
          <Button
            ref={setFoldedPillRef}
            {...PILL_LOOK[foldedStatus]}
            size="compact-xs"
            h={PILL_HEIGHT}
            rightSection={I.chevD}
            data-testid="query-bar-options-folded"
            data-status={foldedStatus}
            style={{ flexShrink: 0 }}
          >
            {setCount > 0 ? `Options · ${setCount}` : 'Options'}
          </Button>
        </Menu.Target>
        <Menu.Dropdown>
          {shown.map((pill) => (
            <Menu.Item key={pill.key} data-status={pill.status} onClick={() => openPill(pill.key)}>
              {pill.key === 'project' && pill.status === 'invalid' ? `${pill.name}: invalid` : pill.label}
            </Menu.Item>
          ))}
          <Menu.Divider />
          <Menu.CheckboxItem
            checked={expanded}
            onChange={(next) => onPatch({ optionsExpanded: next })}
            closeMenuOnClick
          >
            Keep options expanded
          </Menu.CheckboxItem>
        </Menu.Dropdown>
      </Menu>
    </span>
    );
  };
  // The editor of the option picked from the folded menu: one popover, anchored
  // to the folded pill, committing through the same open and close path as a
  // pill's own. Project's editor is its own control, anchored the same way.
  const foldedKey = openKey !== null && openKey !== 'project' ? openKey : null;
  const foldedEditor = (
    <OptionPopover
      pill={pillOf(foldedKey ?? 'sort')}
      opened={foldedKey !== null}
      onOpen={() => undefined}
      onClose={(refocus) => closePill(foldedKey ?? 'sort', refocus)}
      onRun={runNow}
      buttonRef={() => undefined}
      target={
        <span style={{ display: 'inline-flex' }}>
          <FieldsControl controlled={projectControlled} projection={projection} target={foldedPill} />
        </span>
      }
    >
      {foldedKey === null ? null : <OptionEditor optionKey={foldedKey as Exclude<OptionKey, 'project'>} inPill />}
    </OptionPopover>
  );

  return (
    // Option pills (W05 §9.2, §10.2): one attached group. With "Keep
    // options expanded" on, the options are the grid below and only
    // Project, which the grid never held, stays a pill. From the folded
    // form on, the group is one `Options` pill.
    <div
      data-testid="query-bar-options"
      data-hint-anchor={expanded ? undefined : 'find.options'}
      // Set options can outgrow the group's budget; the group gives way
      // (its pills ellipsize) before the filter's minimum or the controls do.
      style={{ ...groupStyle, flexShrink: folded ? 0 : 1, minWidth: 0 }}
    >
      {folded ? (
        foldedEditor
      ) : (
        <div
          data-testid="query-bar-options-group"
          style={{
            display: 'flex',
            alignItems: 'center',
            boxSizing: 'border-box',
            height: 24,
            minWidth: 0,
            padding: '0 1px',
            // eslint-disable-next-line no-restricted-syntax -- W05 §10.2 fixes the pills' gap at 2px; no token is that size
            gap: 2,
            border: `1px solid ${T.border}`,
            borderRadius: 6,
          }}
        >
          {/* Set options can outrun the group's room. The pills scroll
              rather than clip: a focused or opened one scrolls into view,
              and More lists every one of them, so none is out of reach. */}
          <div
            data-testid="query-bar-options-pills"
            style={{
              display: 'flex',
              alignItems: 'center',
              minWidth: 0,
              height: '100%',
              overflowX: 'auto',
              overflowY: 'hidden',
              scrollbarWidth: 'none',
              // eslint-disable-next-line no-restricted-syntax -- W05 §10.2 fixes the pills' gap at 2px; no token is that size
              gap: 2,
            }}
          >
          {rowPills.map((pill) => {
            if (pill.key === 'project') {
              return <FieldsControl key="project" controlled={projectControlled} projection={projection} />;
            }
            if (expanded) return null;
            const key = pill.key;
            const popover = (
              <OptionPopover
                key={key}
                pill={pill}
                opened={openKey === key}
                onOpen={() => openPill(key)}
                onClose={(refocus) => closePill(key, refocus)}
                onRun={runNow}
                buttonRef={(el) => setPillRef(key, el)}
              >
                <OptionEditor optionKey={key} inPill />
              </OptionPopover>
            );
            // The Sort pill takes a dropped field, as the grid's sort cell does.
            return key === 'sort' ? (
              <span
                key={key}
                {...sortDropProps}
                style={{ display: 'inline-flex', minWidth: 0, borderRadius: T.rs, ...sortDropStyle }}
              >
                {popover}
              </span>
            ) : (
              popover
            );
          })}
          </div>
          <Menu position="bottom-end" shadow="md" width={210}>
            <Menu.Target>
              <Button
                variant="subtle"
                color="gray"
                size="compact-xs"
                h={PILL_HEIGHT}
                px={6}
                aria-label="More options"
                data-testid="query-bar-more"
                style={{ flexShrink: 0 }}
              >
                {I.more}
              </Button>
            </Menu.Target>
            <Menu.Dropdown>
              {/* The row's own pills too, by their values: one scrolled
                  past the group's edge is still a click away. */}
              {!expanded && <Menu.Label>In the row</Menu.Label>}
              {!expanded &&
                rowPills.map((pill) => (
                  <Menu.Item key={pill.key} data-status={pill.status} onClick={() => openPill(pill.key)}>
                    {pill.label}
                  </Menu.Item>
                ))}
              {!expanded && morePills.length > 0 && <Menu.Label>Add</Menu.Label>}
              {!expanded &&
                morePills.map((pill) => (
                  <Menu.Item key={pill.key} onClick={() => openPill(pill.key)}>
                    {pill.name}
                  </Menu.Item>
                ))}
              {!expanded && <Menu.Divider />}
              <Menu.CheckboxItem
                checked={expanded}
                onChange={(next) => onPatch({ optionsExpanded: next })}
                closeMenuOnClick
              >
                Keep options expanded
              </Menu.CheckboxItem>
            </Menu.Dropdown>
          </Menu>
        </div>
      )}
    </div>
  );
}
