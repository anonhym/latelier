-- Migration 028: Note Proposals and trusted Agents (X31 §2).
-- Append-only; never edit after merge. Fixes go in a new migration.

-- One open Note Proposal per Agent and target Collection; collection is '' for a
-- Database's Notes. No foreign keys, like agent_proposals: a Proposal outlives
-- its token, session and Connection, so names are copied at write time.
-- expires_at is 30 days after updated_at and moves with it. decided_at is set
-- when the Proposal is decided or expires, and starts the 90-day retention.
CREATE TABLE agent_note_proposals (
  id              TEXT PRIMARY KEY,
  status          TEXT NOT NULL CHECK (status IN ('pending','later','decided','expired')),
  connection_id   TEXT NOT NULL,
  connection_name TEXT NOT NULL,
  db_name         TEXT NOT NULL CHECK (length(db_name) > 0),
  collection      TEXT NOT NULL DEFAULT '',
  token_id        TEXT NOT NULL,
  token_name      TEXT,
  session_id      TEXT,
  client_name     TEXT,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  decided_at      TEXT,
  expires_at      TEXT NOT NULL,
  CHECK ((status IN ('pending','later')) = (decided_at IS NULL))
);
CREATE UNIQUE INDEX uq_agent_note_proposals_open
  ON agent_note_proposals(token_id, connection_id, db_name, collection) WHERE status IN ('pending','later');
CREATE INDEX idx_agent_note_proposals_status  ON agent_note_proposals(status, created_at, id);
CREATE INDEX idx_agent_note_proposals_token   ON agent_note_proposals(token_id, status);
CREATE INDEX idx_agent_note_proposals_conn    ON agent_note_proposals(connection_id, status);
CREATE INDEX idx_agent_note_proposals_session ON agent_note_proposals(session_id);

-- One line per proposed Note. field_path is '' for the Note on the Collection
-- (or the Database). body is the Agent's text sealed by ColumnCipher against
-- the line's id. note_id is set once the line is accepted, and only then.
CREATE TABLE agent_note_proposal_lines (
  id          TEXT NOT NULL UNIQUE,
  proposal_id TEXT NOT NULL,
  field_path  TEXT NOT NULL DEFAULT '',
  body        BLOB NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('pending','accepted','declined','obsolete')),
  note_id     TEXT,
  PRIMARY KEY (proposal_id, field_path),
  CHECK ((status = 'accepted') = (note_id IS NOT NULL))
);

-- What a submit_notes call did per item (saved / waiting / unchanged, by field
-- path), so the session page can list it per call. Sealed by ColumnCipher
-- against the log row's id; null on every other tool's row.
ALTER TABLE agent_read_log ADD COLUMN result_summary BLOB;

-- "Save Notes without asking", off by default; set only by agentAccess:set-note-trust after main's dialog.
ALTER TABLE agent_tokens ADD COLUMN save_notes_unreviewed INTEGER NOT NULL DEFAULT 0 CHECK (save_notes_unreviewed IN (0,1));

-- schema_version is a one-row table by design, so no WHERE.
UPDATE schema_version SET version = 28;
