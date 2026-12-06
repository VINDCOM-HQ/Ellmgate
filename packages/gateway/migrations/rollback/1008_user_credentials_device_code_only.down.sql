ALTER TABLE user_credentials DROP CONSTRAINT IF EXISTS user_credentials_auth_type_check;
ALTER TABLE user_credentials
    ADD CONSTRAINT user_credentials_auth_type_check CHECK (auth_type IN ('oauth', 'device-code'));
DO $$
BEGIN
    IF to_regclass('_sqlx_migrations') IS NOT NULL THEN
        DELETE FROM _sqlx_migrations WHERE version = 1008;
    END IF;
END $$;
