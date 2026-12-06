CREATE TABLE gateway_deployment_binding (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    tenant_id uuid NOT NULL UNIQUE,
    checked_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE gateway_deployment_binding ENABLE ROW LEVEL SECURITY;
ALTER TABLE gateway_deployment_binding FORCE ROW LEVEL SECURITY;
CREATE POLICY gateway_deployment_binding_read ON gateway_deployment_binding FOR SELECT USING (true);
CREATE POLICY gateway_deployment_binding_initialize ON gateway_deployment_binding FOR INSERT
    WITH CHECK (coalesce(current_setting('app.deployment_binding_init', true), '') = 'on');
CREATE POLICY gateway_deployment_binding_probe ON gateway_deployment_binding FOR UPDATE
    USING (coalesce(current_setting('app.usage_outbox_worker', true), '') = 'on')
    WITH CHECK (coalesce(current_setting('app.usage_outbox_worker', true), '') = 'on');
CREATE FUNCTION gateway_deployment_binding_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.tenant_id <> OLD.tenant_id OR NEW.singleton <> OLD.singleton THEN
        RAISE EXCEPTION 'gateway deployment binding cannot be changed';
    END IF;
    RETURN NEW;
END
$$;
CREATE TRIGGER gateway_deployment_binding_immutable BEFORE UPDATE ON gateway_deployment_binding
    FOR EACH ROW EXECUTE FUNCTION gateway_deployment_binding_immutable();

CREATE TABLE gateway_usage_outbox (
    id uuid PRIMARY KEY,
    tenant_id uuid NOT NULL,
    user_id uuid NOT NULL,
    event_key text NOT NULL CHECK (length(event_key) BETWEEN 1 AND 200),
    payload_ct bytea NOT NULL,
    payload_nonce bytea NOT NULL CHECK (octet_length(payload_nonce) = 12),
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    next_attempt_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, user_id, event_key)
);
CREATE INDEX gateway_usage_outbox_delivery_idx ON gateway_usage_outbox (tenant_id, next_attempt_at, created_at);
ALTER TABLE gateway_usage_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE gateway_usage_outbox FORCE ROW LEVEL SECURITY;
CREATE POLICY gateway_usage_outbox_scope ON gateway_usage_outbox
    USING (tenant_id = (SELECT tenant_id FROM gateway_deployment_binding WHERE singleton) AND tenant_id = gw_tenant() AND (user_id = gw_user() OR coalesce(current_setting('app.usage_outbox_worker', true), '') = 'on'))
    WITH CHECK (tenant_id = (SELECT tenant_id FROM gateway_deployment_binding WHERE singleton) AND tenant_id = gw_tenant() AND (user_id = gw_user() OR coalesce(current_setting('app.usage_outbox_worker', true), '') = 'on'));
