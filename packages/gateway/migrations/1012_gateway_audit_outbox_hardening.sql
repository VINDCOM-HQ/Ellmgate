ALTER TABLE gateway_audit_outbox DROP CONSTRAINT IF EXISTS gateway_audit_outbox_kind_check;
ALTER TABLE gateway_audit_outbox ADD CONSTRAINT gateway_audit_outbox_kind_check
    CHECK (kind IN ('chat_outcome', 'tool_approval', 'session_delete', 'session_retention', 'audit_dropped'));

ALTER TABLE gateway_audit_outbox ADD COLUMN IF NOT EXISTS first_parked_at timestamptz;

CREATE INDEX IF NOT EXISTS gateway_audit_outbox_kind_idx
    ON gateway_audit_outbox (tenant_id, kind);

DROP POLICY IF EXISTS gateway_audit_outbox_scope ON gateway_audit_outbox;
CREATE POLICY gateway_audit_outbox_scope ON gateway_audit_outbox
    USING (
        tenant_id = (SELECT tenant_id FROM gateway_deployment_binding WHERE singleton)
        AND tenant_id = (SELECT gw_tenant())
        AND (SELECT coalesce(current_setting('app.audit_outbox_worker', true), '')) = 'on'
    )
    WITH CHECK (
        tenant_id = (SELECT tenant_id FROM gateway_deployment_binding WHERE singleton)
        AND tenant_id = (SELECT gw_tenant())
        AND (SELECT coalesce(current_setting('app.audit_outbox_worker', true), '')) = 'on'
    );

CREATE TABLE IF NOT EXISTS gateway_audit_drops (
    tenant_id uuid NOT NULL,
    kind text NOT NULL CHECK (kind IN ('chat_outcome', 'tool_approval', 'session_delete', 'session_retention')),
    reason text NOT NULL CHECK (reason IN ('outbox_full', 'undeliverable')),
    dropped bigint NOT NULL CHECK (dropped BETWEEN 1 AND 9007199254740991),
    first_dropped_at timestamptz NOT NULL,
    last_dropped_at timestamptz NOT NULL,
    CHECK (first_dropped_at <= last_dropped_at),
    PRIMARY KEY (tenant_id, kind, reason)
);

ALTER TABLE gateway_audit_drops ENABLE ROW LEVEL SECURITY;
ALTER TABLE gateway_audit_drops FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS gateway_audit_drops_scope ON gateway_audit_drops;
CREATE POLICY gateway_audit_drops_scope ON gateway_audit_drops
    USING (
        tenant_id = (SELECT tenant_id FROM gateway_deployment_binding WHERE singleton)
        AND tenant_id = (SELECT gw_tenant())
        AND (SELECT coalesce(current_setting('app.audit_outbox_worker', true), '')) = 'on'
    )
    WITH CHECK (
        tenant_id = (SELECT tenant_id FROM gateway_deployment_binding WHERE singleton)
        AND tenant_id = (SELECT gw_tenant())
        AND (SELECT coalesce(current_setting('app.audit_outbox_worker', true), '')) = 'on'
    );
