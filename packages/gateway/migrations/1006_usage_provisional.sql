CREATE TABLE gateway_usage_instances (
    instance_id uuid PRIMARY KEY,
    tenant_id uuid NOT NULL,
    started_at timestamptz NOT NULL DEFAULT now(),
    heartbeat_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX gateway_usage_instances_liveness_idx ON gateway_usage_instances (tenant_id, heartbeat_at);
ALTER TABLE gateway_usage_instances ENABLE ROW LEVEL SECURITY;
ALTER TABLE gateway_usage_instances FORCE ROW LEVEL SECURITY;
CREATE POLICY gateway_usage_instances_scope ON gateway_usage_instances
    USING (tenant_id = (SELECT tenant_id FROM gateway_deployment_binding WHERE singleton) AND tenant_id = gw_tenant() AND coalesce(current_setting('app.usage_outbox_worker', true), '') = 'on')
    WITH CHECK (tenant_id = (SELECT tenant_id FROM gateway_deployment_binding WHERE singleton) AND tenant_id = gw_tenant() AND coalesce(current_setting('app.usage_outbox_worker', true), '') = 'on');

CREATE TABLE gateway_usage_provisional (
    id uuid PRIMARY KEY,
    tenant_id uuid NOT NULL,
    user_id uuid NOT NULL,
    event_key text NOT NULL CHECK (length(event_key) BETWEEN 1 AND 200),
    payload_ct bytea NOT NULL,
    payload_nonce bytea NOT NULL CHECK (octet_length(payload_nonce) = 12),
    payload_version bigint NOT NULL DEFAULT 1 CHECK (payload_version > 0),
    state text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'finalized', 'swept', 'dead')),
    owner_instance uuid NOT NULL,
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    next_attempt_at timestamptz NOT NULL DEFAULT now(),
    lease_until timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    heartbeat_at timestamptz NOT NULL DEFAULT now(),
    closed_at timestamptz,
    UNIQUE (tenant_id, user_id, event_key)
);
CREATE INDEX gateway_usage_provisional_sweep_idx ON gateway_usage_provisional (tenant_id, state, next_attempt_at);
CREATE INDEX gateway_usage_provisional_user_idx ON gateway_usage_provisional (tenant_id, user_id, state);
ALTER TABLE gateway_usage_provisional ENABLE ROW LEVEL SECURITY;
ALTER TABLE gateway_usage_provisional FORCE ROW LEVEL SECURITY;
CREATE POLICY gateway_usage_provisional_scope ON gateway_usage_provisional
    USING (tenant_id = (SELECT tenant_id FROM gateway_deployment_binding WHERE singleton) AND tenant_id = gw_tenant() AND (user_id = gw_user() OR coalesce(current_setting('app.usage_outbox_worker', true), '') = 'on'))
    WITH CHECK (tenant_id = (SELECT tenant_id FROM gateway_deployment_binding WHERE singleton) AND tenant_id = gw_tenant() AND (user_id = gw_user() OR coalesce(current_setting('app.usage_outbox_worker', true), '') = 'on'));
