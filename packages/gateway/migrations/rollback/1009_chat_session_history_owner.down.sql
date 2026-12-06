ALTER TABLE chat_sessions DROP CONSTRAINT IF EXISTS chat_sessions_history_owner_check;
ALTER TABLE chat_sessions DROP COLUMN IF EXISTS history_owner;
DO $$
BEGIN
    IF to_regclass('_sqlx_migrations') IS NOT NULL THEN
        DELETE FROM _sqlx_migrations WHERE version = 1009;
    END IF;
END $$;
