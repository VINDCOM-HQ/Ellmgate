ALTER TABLE "security_config"
ADD COLUMN IF NOT EXISTS "pci_protection" jsonb NOT NULL DEFAULT '{"enabled": false, "action": "redact", "validateLuhn": true}'::jsonb;
