DROP TABLE IF EXISTS gateway_audit_drops;

ALTER TABLE gateway_audit_outbox NO FORCE ROW LEVEL SECURITY;
DELETE FROM gateway_audit_outbox WHERE kind = 'audit_dropped';
ALTER TABLE gateway_audit_outbox FORCE ROW LEVEL SECURITY;

DROP INDEX IF EXISTS gateway_audit_outbox_kind_idx;

ALTER TABLE gateway_audit_outbox DROP COLUMN IF EXISTS first_parked_at;

ALTER TABLE gateway_audit_outbox DROP CONSTRAINT IF EXISTS gateway_audit_outbox_kind_check;
ALTER TABLE gateway_audit_outbox ADD CONSTRAINT gateway_audit_outbox_kind_check
    CHECK (kind IN ('chat_outcome', 'tool_approval', 'session_delete', 'session_retention'));

DROP POLICY IF EXISTS gateway_audit_outbox_scope ON gateway_audit_outbox;
CREATE POLICY gateway_audit_outbox_scope ON gateway_audit_outbox
    USING (
        tenant_id = (SELECT tenant_id FROM gateway_deployment_binding WHERE singleton)
        AND tenant_id = gw_tenant()
        AND coalesce(current_setting('app.audit_outbox_worker', true), '') = 'on'
    )
    WITH CHECK (
        tenant_id = (SELECT tenant_id FROM gateway_deployment_binding WHERE singleton)
        AND tenant_id = gw_tenant()
        AND coalesce(current_setting('app.audit_outbox_worker', true), '') = 'on'
    );

DO $$
BEGIN
    IF to_regclass('_sqlx_migrations') IS NOT NULL THEN
        DELETE FROM _sqlx_migrations WHERE version = 1012;
    END IF;
END $$;
