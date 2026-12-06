-- Add encrypted config signing secret column to tenant table.
-- PCI DSS Req 3.5: stored authentication data must be rendered unreadable.
-- The application reads from enc first, falls back to plaintext for
-- pre-migration tenants (see getConfigSigningSecret).

ALTER TABLE tenant ADD COLUMN IF NOT EXISTS config_signing_secret_enc TEXT;
