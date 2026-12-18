-- Migration 027: why an Agent Read Log row was cut (X27 §11.1).
-- Append-only; never edit after merge. Fixes go in a new migration.

-- The limits a call hit: 'limit' (the row cap), 'bytes' (the size cap) or both.
-- NULL means the call was not cut, or the row predates this column; the
-- boolean `truncated` still says a legacy row was cut, without the reason.
ALTER TABLE agent_read_log ADD COLUMN applied_limits TEXT
  CHECK (applied_limits IS NULL OR applied_limits IN ('limit','bytes','limit,bytes'));

-- schema_version is a one-row table by design, so no WHERE.
UPDATE schema_version SET version = 27;
