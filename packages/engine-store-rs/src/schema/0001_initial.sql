CREATE TABLE meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
) STRICT;

CREATE TABLE workspace (
  id TEXT PRIMARY KEY,
  updated_ms INTEGER NOT NULL,
  rv INTEGER NOT NULL,
  body BLOB NOT NULL
) STRICT;

CREATE TABLE session (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  parent_id TEXT REFERENCES session(id) ON DELETE SET NULL,
  created_ms INTEGER NOT NULL,
  updated_ms INTEGER NOT NULL,
  archived_ms INTEGER,
  origin TEXT NOT NULL DEFAULT 'local' CHECK (origin IN ('local', 'fork', 'child')),
  next_seq INTEGER NOT NULL DEFAULT 1,
  rv INTEGER NOT NULL,
  body BLOB NOT NULL
) STRICT;
CREATE INDEX session_by_workspace ON session(workspace_id, updated_ms DESC);
CREATE INDEX session_by_parent ON session(parent_id);

CREATE TABLE session_lease (
  session_id TEXT PRIMARY KEY REFERENCES session(id) ON DELETE CASCADE,
  holder TEXT NOT NULL,
  expires_ms INTEGER NOT NULL,
  cancel_requested INTEGER NOT NULL DEFAULT 0 CHECK (cancel_requested IN (0, 1))
) STRICT;
CREATE INDEX session_lease_by_expiry ON session_lease(expires_ms);

CREATE TABLE message (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES session(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  created_ms INTEGER NOT NULL,
  next_block INTEGER NOT NULL DEFAULT 1,
  rv INTEGER NOT NULL,
  body BLOB NOT NULL,
  UNIQUE (session_id, seq)
) STRICT;

CREATE TABLE block (
  id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL REFERENCES message(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  type TEXT NOT NULL,
  rv INTEGER NOT NULL,
  body BLOB NOT NULL,
  UNIQUE (message_id, seq)
) STRICT;
CREATE INDEX block_by_session ON block(session_id, type);

CREATE TABLE checkpoint (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES session(id) ON DELETE CASCADE,
  message_id TEXT NOT NULL,
  created_ms INTEGER NOT NULL,
  rv INTEGER NOT NULL,
  body BLOB NOT NULL
) STRICT;
CREATE INDEX checkpoint_by_session ON checkpoint(session_id, created_ms);

CREATE TABLE session_state (
  session_id TEXT NOT NULL REFERENCES session(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('todo', 'diff')),
  rv INTEGER NOT NULL,
  body BLOB NOT NULL,
  PRIMARY KEY (session_id, kind)
) STRICT;

CREATE TABLE memory_fact (
  id TEXT PRIMARY KEY,
  workspace TEXT NOT NULL,
  updated_ms INTEGER NOT NULL,
  rv INTEGER NOT NULL,
  body BLOB NOT NULL
) STRICT;
CREATE INDEX memory_by_workspace ON memory_fact(workspace, updated_ms DESC);

CREATE TABLE schema_migration (
  version INTEGER PRIMARY KEY,
  applied_ms INTEGER NOT NULL,
  engine TEXT NOT NULL
) STRICT;
