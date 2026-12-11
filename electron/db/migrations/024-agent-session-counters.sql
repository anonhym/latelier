-- Migration 024: stored call counts on Agent sessions (X27 §17.6).
-- Append-only; never edit after merge. Fixes go in a new migration.

-- Lifetime totals of the session, kept by AgentReadLogRepo.insert in the same
-- transaction as each log row. A paused call's asking round (INPUT_REQUIRED)
-- is not a call. Refused and failed follow X27 §17.5; an outcome that is not
-- listed as refused, ok or asking counts as failed. Pruning the log does not
-- lower them. last_call_at is null while the session has had no call.
ALTER TABLE agent_sessions ADD COLUMN call_count    INTEGER NOT NULL DEFAULT 0;
ALTER TABLE agent_sessions ADD COLUMN refused_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE agent_sessions ADD COLUMN failed_count  INTEGER NOT NULL DEFAULT 0;
ALTER TABLE agent_sessions ADD COLUMN last_call_at  TEXT;

-- Backfill from the log rows still held. The refused list below is the one in
-- electron/agent/outcomeClass.ts, and a spec compares the two.
UPDATE agent_sessions SET
  call_count = (SELECT COUNT(*) FROM agent_read_log l
                WHERE l.session_id = agent_sessions.id AND l.outcome <> 'INPUT_REQUIRED'),
  refused_count = (SELECT COUNT(*) FROM agent_read_log l
                WHERE l.session_id = agent_sessions.id AND l.outcome IN
                  ('ACCESS_OFF','ALREADY_CONFIGURED','INVALID_INPUT','JS_NOT_ALLOWED','NAMESPACE_DENIED',
                   'NOT_OPEN','NOT_SHARED','PROPOSAL_DECLINED','PROPOSAL_LIMIT','STAGE_NOT_ALLOWED')),
  failed_count = (SELECT COUNT(*) FROM agent_read_log l
                WHERE l.session_id = agent_sessions.id AND l.outcome NOT IN
                  ('ok','INPUT_REQUIRED','ACCESS_OFF','ALREADY_CONFIGURED','INVALID_INPUT','JS_NOT_ALLOWED',
                   'NAMESPACE_DENIED','NOT_OPEN','NOT_SHARED','PROPOSAL_DECLINED','PROPOSAL_LIMIT','STAGE_NOT_ALLOWED')),
  last_call_at = (SELECT MAX(l.ts) FROM agent_read_log l
                WHERE l.session_id = agent_sessions.id AND l.outcome <> 'INPUT_REQUIRED');

-- One index per sort of agentAccess:list-sessions, the token first for the Agent
-- page. 021 already has idx_agent_sessions_token on (token_id, started_at, id).
-- An ORDER BY must spell COALESCE(last_call_at, started_at) as it is spelled here.
CREATE INDEX idx_agent_sessions_started    ON agent_sessions(started_at, id);
CREATE INDEX idx_agent_sessions_tok_active ON agent_sessions(token_id, COALESCE(last_call_at, started_at), id);
CREATE INDEX idx_agent_sessions_tok_calls  ON agent_sessions(token_id, call_count, id);
CREATE INDEX idx_agent_sessions_active     ON agent_sessions(COALESCE(last_call_at, started_at), id);
CREATE INDEX idx_agent_sessions_calls      ON agent_sessions(call_count, id);

-- schema_version is a one-row table by design, so no WHERE.
UPDATE schema_version SET version = 24;
