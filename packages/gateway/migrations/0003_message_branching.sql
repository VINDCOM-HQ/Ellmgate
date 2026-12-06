-- Message branching / variant navigation.
--
-- Turns the flat message list into a real tree: regenerating an assistant reply
-- or editing a user turn creates a SIBLING (same parent) instead of deleting the
-- tail. `chat_sessions.active_leaf_id` marks the tip of the currently-active
-- branch; the active conversation path is the walk from that leaf up to the root
-- via `parent_id`, reversed.
--
-- See packages/gateway/src/routes/chat.rs (branch writes + recursive history) and
-- the WebUI tree reconstruction.

-- 1. Active-leaf pointer. ON DELETE SET NULL: if the leaf message is removed the
--    pointer clears; delete handlers repoint it to the parent first so this only
--    fires as a safety net.
ALTER TABLE chat_sessions
    ADD COLUMN active_leaf_id uuid REFERENCES chat_messages(id) ON DELETE SET NULL;

-- 2. Backfill parent_id into a linear chain per session, ordered by (created_at,
--    id) for a deterministic tiebreak. This is a no-op for assistant rows (their
--    parent is already the immediately-preceding user turn) and links the
--    previously-NULL user turns to the prior assistant, so the recursive walk
--    reproduces the exact pre-branch linear order for existing conversations.
--
--    The backfill is a cross-tenant data migration, so it must NOT run under the
--    per-user RLS policies (which call gw_tenant()/gw_user() and would error
--    when the app.* GUCs aren't set). The migration role is the table owner;
--    disable RLS for the duration, then re-enable + re-FORCE. This is why a
--    non-superuser app role can run migrations at all (a superuser would have
--    bypassed RLS and masked the problem).
ALTER TABLE chat_messages DISABLE ROW LEVEL SECURITY;
ALTER TABLE chat_sessions DISABLE ROW LEVEL SECURITY;

WITH ordered AS (
    SELECT
        id,
        lag(id) OVER (PARTITION BY session_id ORDER BY created_at, id) AS prev_id
    FROM chat_messages
)
UPDATE chat_messages m
SET parent_id = o.prev_id
FROM ordered o
WHERE m.id = o.id;

-- 3. Point each session's active leaf at its last message on the linear chain.
UPDATE chat_sessions s
SET active_leaf_id = (
    SELECT m.id
    FROM chat_messages m
    WHERE m.session_id = s.id
    ORDER BY m.created_at DESC, m.id DESC
    LIMIT 1
);

-- 4. parent_id becomes a real tree edge: deleting a node removes its whole
--    subtree (the branch from there down) rather than orphaning children into
--    new roots. Swap ON DELETE SET NULL -> CASCADE. (RLS is still disabled here
--    so the constraint's revalidation scan doesn't hit gw_tenant().)
ALTER TABLE chat_messages
    DROP CONSTRAINT chat_messages_parent_id_fkey,
    ADD CONSTRAINT chat_messages_parent_id_fkey
        FOREIGN KEY (parent_id) REFERENCES chat_messages(id) ON DELETE CASCADE;

-- Index children lookups (sibling enumeration + subtree walks).
CREATE INDEX chat_messages_parent_idx
    ON chat_messages (tenant_id, parent_id);

-- Re-enable + re-FORCE RLS now the data migration + FK revalidation are done.
ALTER TABLE chat_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_messages FORCE  ROW LEVEL SECURITY;
ALTER TABLE chat_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_sessions FORCE  ROW LEVEL SECURITY;
