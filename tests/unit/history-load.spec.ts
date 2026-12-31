// W10 §1, Aggregation tab usage: what Load writes to the tab, and its Undo.
// `toStrictEqual` throughout: a patch is spread over the tab state, so a key
// that is missing and a key that is `undefined` do different things.
import { describe, expect, it } from 'vitest';
import type { AggregationTabState } from '@shared/types';
import { DEFAULT_AGGREGATION_TAB_STATE } from '@shared/defaults';
import { loadedPipelinePatch, restoredPipelinePatch } from '../../src/pages/Workspace/Aggregation/historyLoad';

const stages = [{ id: 4, op: '$match', body: '{}', enabled: true }];

const saved: AggregationTabState = {
  ...DEFAULT_AGGREGATION_TAB_STATE,
  stages: [{ id: 1, op: '$sort', body: '{"a":1}', enabled: false }],
  activeStageId: 1,
  multiOpen: true,
  openStageIds: [1],
  name: 'Monthly',
  savedId: 's1',
  dirty: false,
  agentSeeded: true,
  outputHeight: 321,
  lastRun: { rows: [1], durationMs: 2, ranAt: '2026-01-01T00:00:00.000Z', stageCounts: {}, stageSamples: {} },
};

describe('loadedPipelinePatch', () => {
  it('is a new unsaved pipeline: every trace of the old one is cleared by an explicit key', () => {
    expect(loadedPipelinePatch(stages, false)).toStrictEqual({
      stages,
      activeStageId: null,
      openStageIds: [],
      name: undefined,
      savedId: undefined,
      dirty: true,
      lastRun: undefined,
      agentSeeded: undefined,
    });
  });

  it('marks an Agent’s pipeline as from an Agent', () => {
    expect(loadedPipelinePatch(stages, true).agentSeeded).toBe(true);
  });
});

describe('restoredPipelinePatch', () => {
  it('undoes a Load exactly', () => {
    const loaded = { ...saved, ...loadedPipelinePatch(stages, true) };
    expect({ ...loaded, ...restoredPipelinePatch(saved) }).toStrictEqual(saved);
  });

  it('clears what the replaced pipeline did not have', () => {
    const plain: AggregationTabState = { ...DEFAULT_AGGREGATION_TAB_STATE, stages };
    expect(restoredPipelinePatch(plain)).toStrictEqual({
      stages,
      activeStageId: plain.activeStageId,
      multiOpen: undefined,
      openStageIds: undefined,
      name: undefined,
      savedId: undefined,
      dirty: plain.dirty,
      lastRun: undefined,
      agentSeeded: undefined,
    });
  });
});
