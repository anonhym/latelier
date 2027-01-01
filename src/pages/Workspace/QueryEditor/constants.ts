import type { OptionKey, RunProblem } from '../optionPills';

/** The element id of each clause's notice, which its input is described by. */
export const NOTICE_IDS: Record<RunProblem['clause'], string> = {
  filter: 'query-bar-filter-error',
  sort: 'query-bar-sort-error',
  project: 'query-bar-projection-error',
  limit: 'query-bar-limit-error',
  skip: 'query-bar-skip-error',
  collation: 'query-bar-collation-error',
  hint: 'query-bar-hint-error',
  maxTimeMS: 'query-bar-maxtime-error',
  readPreference: 'query-bar-readpref-error',
};

/** The part of each option editor's ids (`query-bar-<part>-label`), as the grid always named them. */
export const EDITOR_IDS: Record<Exclude<OptionKey, 'project'>, string> = {
  sort: 'sort',
  limit: 'limit',
  skip: 'skip',
  collation: 'collation',
  hint: 'hint',
  maxTimeMS: 'maxtime',
  readPreference: 'readpref',
};

/** Pills sit in a 24px group with a 1px border, so each is two pixels shorter. */
export const PILL_HEIGHT = 22;
