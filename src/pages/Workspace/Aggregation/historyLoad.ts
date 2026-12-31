import type { AggregationTabState, Stage } from '@shared/types';

/**
 * What Load in the Aggregation history writes to the tab, and what its Undo
 * writes back (W10 §1, Aggregation tab usage). A patch is spread over the tab
 * state, so every field is written out, `undefined` ones included: a missing
 * key would leave the other pipeline's value in place.
 */

/** Everything that says which pipeline the tab holds and how it is shown. */
export type PipelinePatch = Required<Pick<AggregationTabState, 'stages' | 'activeStageId'>> & {
  [K in 'name' | 'savedId' | 'multiOpen' | 'openStageIds' | 'dirty' | 'lastRun' | 'agentSeeded']: AggregationTabState[K] | undefined;
};

/**
 * A pipeline from the history as a new, unsaved one. With no `savedId`, Save
 * asks for a name, so it can never overwrite the saved pipeline that was open.
 */
export function loadedPipelinePatch(stages: Stage[], fromAgent: boolean): Omit<PipelinePatch, 'multiOpen'> {
  return {
    stages,
    activeStageId: null,
    openStageIds: [],
    name: undefined,
    savedId: undefined,
    dirty: true,
    lastRun: undefined,
    agentSeeded: fromAgent ? true : undefined,
  };
}

/** The pipeline `state` holds, as the patch that puts it back after a Load. */
export function restoredPipelinePatch(state: AggregationTabState): PipelinePatch {
  return {
    stages: state.stages,
    activeStageId: state.activeStageId,
    multiOpen: state.multiOpen,
    openStageIds: state.openStageIds,
    name: state.name,
    savedId: state.savedId,
    dirty: state.dirty,
    lastRun: state.lastRun,
    agentSeeded: state.agentSeeded,
  };
}
