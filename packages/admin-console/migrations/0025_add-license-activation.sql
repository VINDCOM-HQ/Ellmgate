-- License Activation Fields
-- Adds license management columns to the tenant table for VINDCOM activation server integration.

-- Create enum types for license tier and status
DO $$ BEGIN
  CREATE TYPE license_tier AS ENUM ('free', 'trial', 'team', 'enterprise');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE license_status AS ENUM ('active', 'expired', 'grace_period', 'suspended');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- Add license columns to tenant table
ALTER TABLE tenant ADD COLUMN IF NOT EXISTS license_key_enc TEXT;
ALTER TABLE tenant ADD COLUMN IF NOT EXISTS license_tier license_tier DEFAULT 'free';
ALTER TABLE tenant ADD COLUMN IF NOT EXISTS license_max_seats INTEGER DEFAULT 5;
ALTER TABLE tenant ADD COLUMN IF NOT EXISTS license_status license_status DEFAULT 'active';
ALTER TABLE tenant ADD COLUMN IF NOT EXISTS license_features JSONB;
ALTER TABLE tenant ADD COLUMN IF NOT EXISTS license_expires_at TIMESTAMPTZ;
ALTER TABLE tenant ADD COLUMN IF NOT EXISTS last_license_check_at TIMESTAMPTZ;
ALTER TABLE tenant ADD COLUMN IF NOT EXISTS grace_period_until TIMESTAMPTZ;
ALTER TABLE tenant ADD COLUMN IF NOT EXISTS activation_server_url TEXT;
ALTER TABLE tenant ADD COLUMN IF NOT EXISTS tenant_api_key_enc TEXT;
