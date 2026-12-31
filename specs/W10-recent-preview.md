# W10 — Recent queries + preview field preferences

> **Status: Accepted.** §1–§6 shipped; the preview-field preferences in §2 were removed, §6 moved the Recent list into the Filter Bar's History popover, and the Aggregation view has its own History (§1, Aggregation tab usage).

## Purpose

Two small persistence features bundled because they share the same UX footprint: they both scope by connection/db/collection and both are exposed via the workspace panes. Recent gives users a view of their most recent runs to re-use; preview fields persist the user's chosen display columns across sessions.

## Scope

- **In**: `RecentQueryRepo`, `RecentQueryService`, capture hook called from W03 and A04, `recent:*` IPC channels, Recent tab UI; `PreviewFieldsRepo` + `prefs:previewFields` IPC, integration with W06 preview picker.
- **Out**: Analytics, export of recent (deferred).

## Dependencies

- F02 (`recent_queries`, `preview_fields`), W03 / A04 (producers of recent), W06 (consumer of preview fields).

## 1. Recent queries

### Types

```ts
export type RecentKind = 'find' | 'aggregation';

export interface RecentQuery {
  id: string;
  connectionId: string;
  dbName: string;
  collection: string;
  kind: RecentKind;
  payload: SavedPayload;       // same shape as W09, minus `script`
  ranAt: string;
  durationMs: number;
  resultCount?: number;
  errorCode?: string;
}
```

### Capture

- `QueryService.find` (W03) calls `RecentQueryService.recordFind(input, durationMs, resultCount, errorCode?)`.
- `AggregationService.run` (A04) calls `recordAggregation(...)`.
- `recordError` is called when a run throws, preserving the payload for "Try again" flows.

### Caps & retention

- Per `connectionId`: at most **200** entries. Oldest evicted on insert (ordered by `ran_at ASC`).
- Retention: 30 days. A daily maintenance tick (triggered on app startup) deletes older rows.
- Failed runs count toward the cap. Users can re-run to see if their env was the problem.

### IPC channels

| Channel           | Input                                               | Output              |
| ----------------- | --------------------------------------------------- | ------------------- |
| `recent:list`     | `{ connectionId?, dbName?, collection?, kind?, limit? }` | `RecentQuery[]` |
| `recent:get`      | `{ id }`                                            | `RecentQuery`       |
| `recent:clear`    | `{ connectionId?, collection? }`                    | `{ deleted: number }` |

List returns ordered by `ran_at DESC`, default limit 50.

### Recent tab UI

Inside the Builder pane of a collection tab:
- Filter to `{ connectionId, dbName, collection }` by default.
- Each row:
  - Relative timestamp, kind icon, one-line summary of the payload (first condition or first stage + `…`).
  - Right side: `durationMs`, `resultCount`, or an error badge.
  - Actions: `Run here`, `Open in new tab`, `Copy MQL`.
- "Clear all for this collection" link at the bottom → `recent:clear`.

### Aggregation tab usage

The Aggregation view has its own history: a `History ▾` button in the pipeline bar, right after `Save ▾` ([A01 §9.2](./A01-aggregation-shell.md)), opens a 360px popover. It has no Saved list.

- **Rows.** The user's pipeline runs on this Connection, database and collection (`recent:list` with `kind: 'aggregation'`) and the Agents' `aggregate` calls on it ([X30 §9](./X30-agents-mode.md)), merged by time, newest first. It is the Documents history's own list: All · Mine · Agents, the search box, ↑↓ with the preview at the bottom, `×N` (De-dup below), Copy, Delete, Clear, an Agent row's Session link and the "All Agent activity" footer.
- **Text.** A row's text is its stages, one per line, as `{$op} {body}`, for the user's rows and the Agents' alike. An Agent row that cannot be loaded shows its request as stored. Copy on a user's row copies the pipeline as an EJSON array, as `Copy ▾` does; on an Agent's row it copies the request.
- **Every row loads and none runs.** The user's rows offer **Load** in place of Run, and Enter loads. Agent rows offer Load only for an `ok`, uncut call with no `$out` or `$merge`; any other offers Copy only. ⌘↵ in the search box is the view's Run, of the pipeline on screen: it loads nothing.
- **Disabled stages are not recorded.** A run records the stages that ran, so Load brings back only those. A stage that was switched off when the pipeline ran is not in the history.
- **Load replaces the pipeline** with a new, unsaved one: the row's stages, no name and no link to a saved pipeline (so Save asks for a name and can never overwrite the saved pipeline that was open), marked unsaved, nothing selected or expanded, and no results. An Agent's pipeline is marked as from an Agent until its first Run; a user's is not.
- **Undo, not a confirm** ([ADR 0013](../docs/adr/0013-destructive-friction.md)). When the replaced pipeline had stages, a toast offers Undo, which puts back exactly what was replaced: stages, name, saved link, unsaved mark, Agent mark, last run, selection and open cards. It is single-level: a second Load replaces the first one's Undo. It goes when the tab changes. A Run still in flight when Undo is used belongs to the pipeline that is gone, so its result is dropped, and a dialog opened on that pipeline (a save, a write confirm) closes. A save still in flight completes, but never links or marks the pipeline now on screen; if it fails, or a confirmed write does, a toast says so.
- **During a run** the button is unavailable and its tooltip says "History waits for the run to finish". A run started while the popover is open closes it. The popover belongs to its tab: a tab switch closes it.
- **Clear and Delete** are scoped to `kind: 'aggregation'`. The find history and saved pipelines are not affected, and the confirm says so. Agent rows are not the user's to delete here.

### De-dup

Storage does not de-duplicate: each run is a distinct row in `recent_queries` (useful for latency comparison), and the IPC returns every row.

The Recent tab collapses them at display time (`mergeConsecutive` in `views/recentRuns.ts`):
- Adjacent rows in list order with the same `connectionId`, `dbName`, `collection`, `kind` and an identical payload (`JSON.stringify`) merge into one.
- The row kept is the newest of the group (the first, since the list is `ran_at DESC`): its `id`, timestamp, duration and result count describe the latest run. It also carries `ids`, every run in the group, newest first.
- The merged row shows `×N` when N > 1. The visible `×N` is `aria-hidden`; a visually hidden "Ran N times" is what assistive tech reads.
- Only neighbours merge. The same query separated by a different one stays two rows, because that order is part of the history.
- Delete on a merged row removes every run in the group (one `recent:clear` per id, each bounded by the tab's scope). The confirm says how many: "Delete these N runs?" … "(N runs)".

## 2. Preview field preferences

### Types

```ts
export interface PreviewFields {
  connectionId: string;
  dbName: string;
  collection: string;
  fields: string[];          // ordered, up to ~10
  updatedAt: string;
}
```

### IPC channels

| Channel                    | Input                                    | Output           |
| -------------------------- | ---------------------------------------- | ---------------- |
| `prefs:getPreviewFields`   | `{ connectionId, dbName, collection }`   | `PreviewFields \| null` |
| `prefs:setPreviewFields`   | `{ connectionId, dbName, collection, fields: string[] }` | `PreviewFields` |

### UX
- On first render of a collection tab: if `null`, derive a sensible default from the first 50 docs:
  - Skip `_id`.
  - Take first 4 top-level scalar fields (string/number/boolean/date) preserving insertion order.
  - Store via `prefs:setPreviewFields`.
- Subsequent changes happen through W06's `PreviewPicker`. Each change writes through immediately (no debounce needed — the event is discrete).

### Invalidation
- If a doc arrives with a completely new field set, existing prefs still apply; the picker just lists the union of fields seen so far.

## 3. Maintenance

A tiny `MaintenanceService` registered at startup runs every 24 hours (and once at boot if the last run was > 24h ago):
- Vacuum recent_queries past 30-day retention.
- Log a summary (`info maintenance`).

## 4. Acceptance criteria

- Each successful or errored query run produces exactly one row in `recent_queries` within 100ms of completion.
- The per-connection cap (200) evicts the oldest rows on insert.
- Retention cleanup removes rows older than 30 days at startup.
- Recent tab lists rows in `ran_at DESC` order; "Run here" re-runs with the exact payload.
- Consecutive identical runs show as one row with a `×N` run count; non-adjacent repeats stay separate rows. Deleting that row deletes all N runs.
- The Aggregation view's History lists the user's pipeline runs and the Agents' `aggregate` calls on the collection by time. Every row that can be loaded offers Load, and no row starts a run.
- Load leaves the tab with an unsaved, unnamed pipeline: Save then asks for a name and never updates the saved pipeline that was open.
- Undo after a Load puts back exactly what was replaced, and never writes to another tab.
- Clear and Delete in the Aggregation history leave the find history alone, and the reverse.
- `prefs:getPreviewFields` returns `null` for an unknown collection; the default-derivation logic then fires.
- Changes to preview fields via the picker persist across relaunches.

## 5. Test cases

### Integration
- **record-find.spec.ts**: run `query:find` → recent row present with matching payload and result count.
- **record-error.spec.ts**: query that errors still inserts a row with `error_code`.
- **cap.spec.ts**: insert 205 rows → 200 survive; 5 oldest evicted.
- **retention.spec.ts**: insert a row dated 31 days ago; call maintenance; row gone.
- **preview-roundtrip.spec.ts**: set → get → same fields.

### Unit
- **history-merge.spec.ts**: rows, text and action by kind.
- **history-load.spec.ts**: the patch Load writes and the one Undo writes, every key explicit.

### E2E
- **a01-aggregation-run.e2e.ts**: run a pipeline, change it, open History, Load: the old stages are back and no run was added.

### Component
- **recent-row.spec.tsx**: mock returns 3 rows → renders with correct summaries; "Run here" dispatches tab hydration + run.
- **aggregation-history.spec.tsx**: merged rows; the All · Mine · Agents filter; Load without `agg:run`; Copy only on refused, cut and write-stage Agent rows; Clear and Delete scoped to `kind: 'aggregation'`; Load over a saved pipeline, then Save opens the modal; Undo; a tab switch closes the popover and retires the Undo; the button unavailable during a run; ⌘↵ in the search box runs and does not load; Undo during a run drops that run's result; Undo closes an open write confirm; a save or a confirmed write that settles after the pipeline was replaced leaves the new one alone and reports a failure.
- **preview-default.spec.tsx**: fresh tab → first 50 docs provided → picker initialized with first 4 scalar fields.
- **picker-persist.spec.tsx**: selecting a new field → `api.prefs.setPreviewFields` called with the new array.

## 6. Amendment — one home for the Recent list

> **Implemented.** The design is [W05 §9.6](./W05-query-bar.md).

- The Recent list leaves the Query Builder's tab row. Its one entry point is `History ▾` in the Filter Bar row, a 360px searchable popover.
- ↑↓ move through the runs and show the highlighted one's query text; Enter loads it.
- Recording, retention and the channels (§1, §3) are unchanged.

### Acceptance criteria

- The Query Builder has no Recent tab; `History ▾` lists this collection's recent runs, newest first.
- A run can be read in the popover before it is loaded.

### Test cases

- **Component**: the popover's list, search and keyboard preview; loading a run replaces the filter and options as the tab did.
