ALTER TABLE chat_messages DROP CONSTRAINT IF EXISTS chat_messages_turn_parameters_pair_check;
ALTER TABLE chat_messages DROP COLUMN IF EXISTS turn_parameters_nonce;
ALTER TABLE chat_messages DROP COLUMN IF EXISTS turn_parameters_ct;
DO $$
BEGIN
    IF to_regclass('_sqlx_migrations') IS NOT NULL THEN
        DELETE FROM _sqlx_migrations WHERE version = 1010;
    END IF;
END $$;
