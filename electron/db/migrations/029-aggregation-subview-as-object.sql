-- Migration 029: store a folded Aggregation sub-view as a JSON object.
-- Append-only; never edit after merge. Fixes go in a new migration.

-- 007 folds an aggregation tab into its collection tab with
-- json_set(..., '$.aggregation', (SELECT json(a.state_json) ...)). A value
-- that comes out of a subquery loses its JSON subtype in SQLite 3.54.1 and
-- later, so json_set stores the sub-view as a quoted string instead of an
-- object, and the tab opens with no stages. Turn any such string back into
-- the object it holds. Only a string that parses to a JSON object is touched;
-- rows whose state_json is not valid JSON are left alone, as in 014.

UPDATE workspace_tabs
SET state_json = json_set(
  state_json,
  '$.aggregation', json(json_extract(state_json, '$.aggregation'))
)
WHERE json_valid(state_json)
  AND json_type(state_json, '$.aggregation') = 'text'
  AND json_valid(json_extract(state_json, '$.aggregation'))
  AND json_type(json_extract(state_json, '$.aggregation')) = 'object';

-- 014 dropped '$.aggregation.lastRun' from every row, but it could not reach
-- inside a sub-view still stored as a string. Drop it now that it is an
-- object, so no persisted result documents are kept.
UPDATE workspace_tabs
SET state_json = json_remove(state_json, '$.aggregation.lastRun')
WHERE json_valid(state_json)
  AND json_type(state_json, '$.aggregation.lastRun') IS NOT NULL;

-- schema_version is a one-row table by design, so no WHERE.
UPDATE schema_version SET version = 29;
