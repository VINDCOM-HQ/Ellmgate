ALTER TABLE chat_sessions DROP CONSTRAINT IF EXISTS chat_sessions_policy_hold_check;
ALTER TABLE chat_sessions DROP COLUMN IF EXISTS policy_hold_at;
ALTER TABLE chat_sessions DROP COLUMN IF EXISTS policy_hold_class;
ALTER TABLE chat_sessions DROP COLUMN IF EXISTS policy_hold_reason;
DO $$
BEGIN
    IF to_regclass('_sqlx_migrations') IS NOT NULL THEN
        DELETE FROM _sqlx_migrations WHERE version = 1013;
    END IF;
END $$;
