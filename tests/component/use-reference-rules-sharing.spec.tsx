import { describe, it, expect, afterEach, vi } from 'vitest';
import { act, render, renderHook, screen, waitFor } from '../helpers/render';
import { ReferenceDrawer } from '../../src/features/references/ReferenceDrawer';
import { useReferenceRules } from '../../src/features/references/useReferenceRules';
import { notifyReferenceRulesChanged } from '../../src/features/connections/familyChanged';
import { installAtelierMock, uninstallAtelierMock } from '../helpers/atelierMock';
import type { IpcApi } from '@shared/ipc';
import type { EffectiveReferenceRule } from '@shared/types';

afterEach(() => uninstallAtelierMock());

// Employees point at their manager, another employee: following it opens a drawer on the Collection the tab already shows.
const MANAGER: EffectiveReferenceRule = {
  id: 'r1',
  owner: { connectionId: 'c1' },
  origin: 'local',
  sourceDb: 'hr',
  sourceCollection: 'employees',
  sourceField: 'managerId',
  targetDb: 'hr',
  targetCollection: 'employees',
  targetField: '_id',
  projection: [],
  enabled: true,
  createdAt: '2026-04-01T00:00:00Z',
  updatedAt: '2026-04-01T00:00:00Z',
};

function Tab() {
  const { rules } = useReferenceRules('c1', 'hr', 'employees');
  return <div data-testid="tab">{rules.map((r) => r.sourceField).join(',')}</div>;
}

function Drawer() {
  return (
    <ReferenceDrawer
      stack={[{ id: 'f1', rule: MANAGER, value: 'e2', label: 'managerId', connectionId: 'c1' }]}
      connectionId="c1"
      pinned={false}
      onPush={vi.fn()}
      onPop={vi.fn()}
      onClose={vi.fn()}
      onTogglePin={vi.fn()}
      width={320}
    />
  );
}

describe('useReferenceRules: readers of one Collection share its rules', () => {
  function install() {
    const list = vi.fn<IpcApi['refs']['list']>(async () => [MANAGER]);
    const resolve = vi.fn<IpcApi['refs']['resolve']>(async () => ({
      ruleId: 'r1',
      found: true,
      documents: [{ _id: 'e2', managerId: 'e3' }],
      durationMs: 0,
    }));
    installAtelierMock({ refs: { list, resolve } });
    return list;
  }

  it('opens a drawer on the Collection the tab shows without asking for its rules again', async () => {
    const list = install();
    const { rerender } = render(<><Tab />{null}</>);
    await waitFor(() => expect(screen.getByTestId('tab').textContent).toBe('managerId'));

    rerender(<><Tab /><Drawer /></>);
    // The nested chip is there, so the drawer did get the rules.
    expect(await screen.findByRole('button', { name: 'Open reference to employees' })).toBeTruthy();
    expect(list).toHaveBeenCalledTimes(1);

    // One change, one read for both.
    act(() => notifyReferenceRulesChanged());
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    await act(async () => {});
    expect(list).toHaveBeenCalledTimes(2);
  });

  it('says the rules are not loaded until the first read of the new Collection settles', async () => {
    const settle: Array<(rows: EffectiveReferenceRule[]) => void> = [];
    const list = vi.fn<IpcApi['refs']['list']>(() => new Promise((res) => settle.push(res as never)));
    installAtelierMock({ refs: { list } });
    const seen: Array<{ c: string; loaded: boolean; count: number }> = [];
    const { result, rerender } = renderHook(
      ({ c }) => {
        const r = useReferenceRules('c1', 'hr', c);
        seen.push({ c, loaded: r.loaded, count: r.rules.length });
        return r;
      },
      { initialProps: { c: 'employees' } },
    );
    await waitFor(() => expect(settle).toHaveLength(1));
    await act(async () => settle[0]!([MANAGER]));
    expect(result.current.loaded).toBe(true);
    expect(result.current.byField.get('managerId')?.id).toBe('r1');

    rerender({ c: 'teams' });
    await waitFor(() => expect(settle).toHaveLength(2));
    // Never "loaded with no rules" on the way: that is what offers to configure the first rule.
    expect(seen.filter((s) => s.c === 'teams' && (s.loaded || s.count > 0))).toEqual([]);
    await act(async () => settle[1]!([]));
    expect(result.current.loaded).toBe(true);
  });

  it('reads nothing without a Collection', async () => {
    const list = install();
    const { result } = renderHook(() => useReferenceRules(null, null, null));
    await act(async () => {
      await result.current.reload();
    });
    expect(list).not.toHaveBeenCalled();
    expect(result.current).toMatchObject({ rules: [], loaded: false, loading: false, error: null });
  });
});
