-- Migration 023: error detail on the Agent Read Log (X27 §17.3).
-- Append-only; never edit after merge. Fixes go in a new migration.

-- server_code and code_name are the server's numeric code and validated code
-- name for a DB_ERROR row. error_message is the exact error text the Agent
-- received, sealed by ColumnCipher (it can hold field names the Agent typed),
-- hence BLOB. All three stay null on ok and INPUT_REQUIRED rows, and on every
-- row written before this migration.
ALTER TABLE agent_read_log ADD COLUMN server_code INTEGER;
ALTER TABLE agent_read_log ADD COLUMN code_name TEXT;
ALTER TABLE agent_read_log ADD COLUMN error_message BLOB;

-- schema_version is a one-row table by design, so no WHERE.
UPDATE schema_version SET version = 23;
