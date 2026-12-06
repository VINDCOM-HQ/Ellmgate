ALTER TABLE "mcp_server" ADD COLUMN IF NOT EXISTS "slug" varchar(64);
--> statement-breakpoint

ALTER TABLE "mcp_server" ADD COLUMN IF NOT EXISTS "original_name" varchar(128);
--> statement-breakpoint

ALTER TABLE "mcp_server" ADD COLUMN IF NOT EXISTS "original_type" varchar(32);
--> statement-breakpoint

ALTER TABLE "mcp_server" ADD COLUMN IF NOT EXISTS "archived_reason" varchar(128);
--> statement-breakpoint

ALTER TABLE "mcp_server" ADD COLUMN IF NOT EXISTS "credential_mode" text DEFAULT 'none' NOT NULL;
--> statement-breakpoint

ALTER TABLE "mcp_server" ADD COLUMN IF NOT EXISTS "previous_credential_mode" text;
--> statement-breakpoint

ALTER TABLE "mcp_server" ADD COLUMN IF NOT EXISTS "credential_mode_changed_at" timestamptz;
--> statement-breakpoint

ALTER TABLE "mcp_server" ADD COLUMN IF NOT EXISTS "credential_mode_changed_by" uuid;
--> statement-breakpoint

ALTER TABLE "mcp_server" ADD COLUMN IF NOT EXISTS "oauth_client_id" uuid;
--> statement-breakpoint

ALTER TABLE "mcp_server" ADD COLUMN IF NOT EXISTS "resource_indicator" varchar(2048);
--> statement-breakpoint

ALTER TABLE "mcp_server" ADD COLUMN IF NOT EXISTS "resource_indicator_source" varchar(32);
--> statement-breakpoint

ALTER TABLE "mcp_server" ADD COLUMN IF NOT EXISTS "requested_scopes" jsonb DEFAULT '[]'::jsonb NOT NULL;
--> statement-breakpoint

ALTER TABLE "mcp_server" ADD COLUMN IF NOT EXISTS "legacy_discovery_enabled" boolean DEFAULT false NOT NULL;
--> statement-breakpoint

ALTER TABLE "mcp_server" ADD COLUMN IF NOT EXISTS "allow_dcr" boolean DEFAULT false NOT NULL;
--> statement-breakpoint

ALTER TABLE "mcp_server" ADD COLUMN IF NOT EXISTS "approval_state" text DEFAULT 'draft' NOT NULL;
--> statement-breakpoint

ALTER TABLE "mcp_server" ADD COLUMN IF NOT EXISTS "approved_by" uuid;
--> statement-breakpoint

ALTER TABLE "mcp_server" ADD COLUMN IF NOT EXISTS "approved_by_email" varchar(320);
--> statement-breakpoint

ALTER TABLE "mcp_server" ADD COLUMN IF NOT EXISTS "approved_at" timestamptz;
--> statement-breakpoint

ALTER TABLE "mcp_server" ADD COLUMN IF NOT EXISTS "suspended_reason" varchar(512);
--> statement-breakpoint

ALTER TABLE "mcp_server" ADD COLUMN IF NOT EXISTS "health_status" text DEFAULT 'unknown' NOT NULL;
--> statement-breakpoint

ALTER TABLE "mcp_server" ADD COLUMN IF NOT EXISTS "health_error_code" varchar(64);
--> statement-breakpoint

ALTER TABLE "mcp_server" ADD COLUMN IF NOT EXISTS "health_checked_at" timestamptz;
--> statement-breakpoint

ALTER TABLE "mcp_server" ADD COLUMN IF NOT EXISTS "health_latency_ms" integer;
--> statement-breakpoint

ALTER TABLE "mcp_server" ADD COLUMN IF NOT EXISTS "health_consecutive_failures" integer DEFAULT 0 NOT NULL;
--> statement-breakpoint

ALTER TABLE "mcp_server" ADD COLUMN IF NOT EXISTS "connect_timeout_ms" integer DEFAULT 30000 NOT NULL;
--> statement-breakpoint

ALTER TABLE "mcp_server" ADD COLUMN IF NOT EXISTS "tool_call_timeout_ms" integer DEFAULT 30000 NOT NULL;
--> statement-breakpoint

ALTER TABLE "mcp_server" ADD COLUMN IF NOT EXISTS "annotation_trust" varchar(16) DEFAULT 'untrusted' NOT NULL;
--> statement-breakpoint

ALTER TABLE "mcp_server" ADD COLUMN IF NOT EXISTS "capture_payloads" boolean DEFAULT false NOT NULL;
--> statement-breakpoint

ALTER TABLE "mcp_server" ADD COLUMN IF NOT EXISTS "user_token_max_cache_ms_override" integer;
--> statement-breakpoint

DO $mig$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'mcp_server_credential_mode_check' AND conrelid = 'public.mcp_server'::regclass
  ) THEN
    ALTER TABLE "mcp_server" ADD CONSTRAINT "mcp_server_credential_mode_check" CHECK (
      "credential_mode" IN ('none', 'tenant_shared', 'per_user_oauth', 'ema', 'identity_forward')
    );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'mcp_server_previous_credential_mode_check' AND conrelid = 'public.mcp_server'::regclass
  ) THEN
    ALTER TABLE "mcp_server" ADD CONSTRAINT "mcp_server_previous_credential_mode_check" CHECK (
      "previous_credential_mode" IS NULL
      OR "previous_credential_mode" IN ('none', 'tenant_shared', 'per_user_oauth', 'ema', 'identity_forward')
    );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'mcp_server_approval_state_check' AND conrelid = 'public.mcp_server'::regclass
  ) THEN
    ALTER TABLE "mcp_server" ADD CONSTRAINT "mcp_server_approval_state_check" CHECK (
      "approval_state" IN ('draft', 'pending_approval', 'approved', 'suspended', 'archived')
    );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'mcp_server_health_status_check' AND conrelid = 'public.mcp_server'::regclass
  ) THEN
    ALTER TABLE "mcp_server" ADD CONSTRAINT "mcp_server_health_status_check" CHECK (
      "health_status" IN (
        'unknown', 'connecting', 'connected', 'disabled',
        'needs_auth', 'needs_client_registration', 'credential_error', 'failed'
      )
    );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'mcp_server_annotation_trust_check' AND conrelid = 'public.mcp_server'::regclass
  ) THEN
    ALTER TABLE "mcp_server" ADD CONSTRAINT "mcp_server_annotation_trust_check" CHECK (
      "annotation_trust" IN ('untrusted', 'trusted')
    );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'mcp_server_timeout_check' AND conrelid = 'public.mcp_server'::regclass
  ) THEN
    ALTER TABLE "mcp_server" ADD CONSTRAINT "mcp_server_timeout_check" CHECK (
      "connect_timeout_ms" BETWEEN 1000 AND 600000 AND "tool_call_timeout_ms" BETWEEN 1000 AND 600000
    );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'mcp_server_tenant_id_uniq' AND conrelid = 'public.mcp_server'::regclass
  ) THEN
    ALTER TABLE "mcp_server" ADD CONSTRAINT "mcp_server_tenant_id_uniq" UNIQUE ("tenant_id", "id");
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'mcp_server_credential_mode_changed_by_fk' AND conrelid = 'public.mcp_server'::regclass
  ) THEN
    ALTER TABLE "mcp_server" ADD CONSTRAINT "mcp_server_credential_mode_changed_by_fk"
      FOREIGN KEY ("credential_mode_changed_by") REFERENCES "user"("id") ON DELETE SET NULL;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'mcp_server_approved_by_fk' AND conrelid = 'public.mcp_server'::regclass
  ) THEN
    ALTER TABLE "mcp_server" ADD CONSTRAINT "mcp_server_approved_by_fk"
      FOREIGN KEY ("approved_by") REFERENCES "user"("id") ON DELETE SET NULL;
  END IF;
END $mig$;
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "mcp_server_tenant_mode_idx" ON "mcp_server" ("tenant_id", "credential_mode");
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "mcp_server_tenant_approval_idx" ON "mcp_server" ("tenant_id", "approval_state", "enabled");
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "mcp_server_oauth_client_idx" ON "mcp_server" ("oauth_client_id");
