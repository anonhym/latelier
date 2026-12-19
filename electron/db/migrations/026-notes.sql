-- Migration 026: Notes (X31 §2).
-- Append-only; never edit after merge. Fixes go in a new migration.

-- A short plain text on a Database, a Collection or a field path, owned by a
-- Connection or a Family like a Reference Rule. collection and field_path are
-- '' for "not this level". body is the text sealed by ColumnCipher against the
-- row's id, NULL exactly when the row is a hidden Override. author_token_id is
-- not a foreign key: a Note outlives the Agent that wrote it.
CREATE TABLE notes (
  id              TEXT PRIMARY KEY,
  connection_id   TEXT,
  family_id       TEXT,
  db_name         TEXT NOT NULL CHECK (length(db_name) > 0),
  collection      TEXT NOT NULL DEFAULT '',
  field_path      TEXT NOT NULL DEFAULT '',
  body            BLOB,
  hidden          INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0,1)),
  reviewed        INTEGER NOT NULL DEFAULT 1 CHECK (reviewed IN (0,1)),
  author_kind     TEXT NOT NULL CHECK (author_kind IN ('user','agent')),
  author_token_id TEXT,
  author_name     TEXT,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  FOREIGN KEY (connection_id) REFERENCES connections(id) ON DELETE CASCADE,
  FOREIGN KEY (family_id) REFERENCES connection_families(id) ON DELETE CASCADE,
  CHECK ((connection_id IS NULL AND family_id IS NOT NULL) OR (connection_id IS NOT NULL AND family_id IS NULL)),
  CHECK (length(field_path) = 0 OR length(collection) > 0),
  CHECK (hidden = 0 OR connection_id IS NOT NULL),
  CHECK ((hidden = 1) = (body IS NULL)),
  CHECK ((author_kind = 'user') = (author_token_id IS NULL)),
  CHECK (reviewed = 1 OR author_kind = 'agent')
);

-- A Connection row and a Family row with the same target collide by design:
-- that is an Override. Each owner gets its own uniqueness.
CREATE UNIQUE INDEX uq_notes_connection_target
  ON notes(connection_id, db_name, collection, field_path) WHERE connection_id IS NOT NULL;
CREATE UNIQUE INDEX uq_notes_family_target
  ON notes(family_id, db_name, collection, field_path) WHERE family_id IS NOT NULL;
-- An Agent's Unreviewed Notes: counted for the cap and deleted all at once.
CREATE INDEX idx_notes_unreviewed_author ON notes(author_token_id) WHERE reviewed = 0;

-- schema_version is a one-row table by design, so no WHERE.
UPDATE schema_version SET version = 26;
