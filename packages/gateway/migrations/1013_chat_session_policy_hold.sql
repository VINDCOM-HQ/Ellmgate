ALTER TABLE chat_sessions
    ADD COLUMN IF NOT EXISTS policy_hold_reason text,
    ADD COLUMN IF NOT EXISTS policy_hold_class text,
    ADD COLUMN IF NOT EXISTS policy_hold_at timestamptz;

ALTER TABLE chat_sessions DROP CONSTRAINT IF EXISTS chat_sessions_policy_hold_check;
ALTER TABLE chat_sessions
    ADD CONSTRAINT chat_sessions_policy_hold_check CHECK (
        (policy_hold_reason IS NULL AND policy_hold_class IS NULL AND policy_hold_at IS NULL)
        OR (
            policy_hold_reason IN ('policy_blocked', 'policy_block_limit', 'session_limit')
            AND policy_hold_class ~ '^[a-z][a-z0-9_]{0,63}$'
            AND policy_hold_at IS NOT NULL
        )
    );
