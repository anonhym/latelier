-- The Agent filter's facets read each token's newest name and group by token;
-- without this index both scan the whole log.
CREATE INDEX idx_agent_read_log_token ON agent_read_log(token_id, ts, id);

-- schema_version is a one-row table by design, so no WHERE.
UPDATE schema_version SET version = 25;
