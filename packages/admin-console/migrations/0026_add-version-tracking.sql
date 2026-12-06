-- Version Tracking
-- Adds tables for tracking available updates from GitHub releases
-- and per-tenant dismiss tracking for update notifications.

CREATE TABLE IF NOT EXISTS system_version (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tui_latest_version VARCHAR(32),
  tui_release_url TEXT,
  admin_console_version VARCHAR(32) NOT NULL DEFAULT '0.1.0',
  last_checked_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS update_dismissed (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenant(id) ON DELETE CASCADE,
  component VARCHAR(32) NOT NULL,
  version VARCHAR(32) NOT NULL,
  dismissed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, component, version)
);
