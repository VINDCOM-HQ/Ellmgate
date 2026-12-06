-- Auto-generate an audit signing key per tenant (like config_signing_secret)
-- Removes the need for the ELLMGATE_AUDIT_SIGNING_KEY env var.

ALTER TABLE tenant ADD COLUMN audit_signing_key VARCHAR(128) NOT NULL DEFAULT gen_random_uuid();
