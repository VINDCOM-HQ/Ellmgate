CREATE TABLE harness_lesson (
  id TEXT PRIMARY KEY,
  workspace TEXT NOT NULL,
  persona TEXT NOT NULL,
  updated_ms INTEGER NOT NULL,
  rv INTEGER NOT NULL,
  body BLOB NOT NULL
) STRICT;
CREATE INDEX lesson_by_scope ON harness_lesson(workspace, persona, updated_ms DESC);
