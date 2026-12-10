ALTER TABLE "session_export_policy"
  ADD COLUMN IF NOT EXISTS "owner_can_download" boolean NOT NULL DEFAULT true;
