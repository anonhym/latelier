import { Menu, UnstyledButton } from '@mantine/core';
import { themeVars } from '../../theme/themeVars';
import { I } from '../../icons';
import type { OverflowGroup } from './tabOverflowList';
import { tabCountLabel } from './tabOverflowList';

/**
 * The strip's tab list (W01 §14.4): a button naming how many tabs are open that
 * opens every one of them, grouped by Connection. A long strip scrolls, and
 * this is the way to a tab that is not on screen, or in a collapsed group,
 * without scrolling to it. Choosing a tab makes it the Focused Tab.
 */
export function TabListMenu({
  groups,
  focusedId,
  agents,
  onActivate,
}: {
  groups: OverflowGroup[];
  focusedId: string | null;
  /** The Agents tab as the list's last entry, or null while it is closed. */
  agents: { label: string; focused: boolean; onActivate: () => void } | null;
  onActivate: (id: string) => void;
}) {
  const T = themeVars;
  const count = groups.reduce((n, g) => n + g.tabs.length, 0) + (agents ? 1 : 0);
  if (count === 0) return null;
  const countLabel = tabCountLabel(count);
  return (
    <Menu position="bottom-end" width={280}>
      <Menu.Target>
        <UnstyledButton
          aria-label={`${countLabel}, open the tab list`}
          className="focus-ring"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: T.gapXs,
            fontSize: T.fsXs,
            padding: '3px 8px',
            border: `1px solid ${T.borderMed}`,
            borderRadius: 5,
            color: T.textMuted,
            whiteSpace: 'nowrap',
          }}
        >
          <span aria-hidden>{countLabel}</span>
          <span aria-hidden style={{ display: 'flex' }}>{I.chevD}</span>
        </UnstyledButton>
      </Menu.Target>
      <Menu.Dropdown style={{ maxHeight: 360, overflowY: 'auto' }}>
        {groups.map((g) => (
          <div key={g.connectionId} role="presentation">
            <Menu.Label>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: T.gapXs }}>
                <span
                  aria-hidden
                  style={{ width: 8, height: 8, borderRadius: '50%', background: g.color ?? T.border, flex: 'none' }}
                />
                {g.name}
              </span>
            </Menu.Label>
            {g.tabs.map((t) => (
              <Menu.Item
                key={t.id}
                onClick={() => onActivate(t.id)}
                aria-current={t.id === focusedId ? 'true' : undefined}
                style={t.id === focusedId ? { fontWeight: 600 } : undefined}
              >
                {t.label}
              </Menu.Item>
            ))}
          </div>
        ))}
        {agents && (
          <div role="presentation">
            <Menu.Label>Agents</Menu.Label>
            <Menu.Item
              onClick={agents.onActivate}
              aria-current={agents.focused ? 'true' : undefined}
              style={agents.focused ? { fontWeight: 600 } : undefined}
            >
              {agents.label}
            </Menu.Item>
          </div>
        )}
      </Menu.Dropdown>
    </Menu>
  );
}
