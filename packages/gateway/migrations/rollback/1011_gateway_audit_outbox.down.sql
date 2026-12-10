DROP TABLE IF EXISTS gateway_audit_outbox;
DO $$
BEGIN
    IF to_regclass('_sqlx_migrations') IS NOT NULL THEN
        DELETE FROM _sqlx_migrations WHERE version = 1011;
    END IF;
END $$;
