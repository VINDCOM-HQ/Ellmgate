CREATE TABLE IF NOT EXISTS "mcp_oauth_client" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "label" varchar(128) NOT NULL,
  "issuer" varchar(2048) NOT NULL,
  "registration_mode" text NOT NULL DEFAULT 'pre_registered',
  "client_id" varchar(2048) NOT NULL,
  "client_secret_enc" text,
  "client_secret_updated_at" timestamptz,
  "token_endpoint_auth_method" varchar(64) NOT NULL DEFAULT 'client_secret_post',
  "cimd_document_url" varchar(2048),
  "redirect_uri" varchar(2048) NOT NULL,
  "default_scopes" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "supports_refresh_token" boolean NOT NULL DEFAULT true,
  "supports_id_jag" boolean NOT NULL DEFAULT false,
  "enabled" boolean NOT NULL DEFAULT true,
  "created_by" uuid REFERENCES "user"("id") ON DELETE SET NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "mcp_oauth_client_tenant_id_uniq" UNIQUE ("tenant_id", "id"),
  CONSTRAINT "mcp_oauth_client_registration_mode_check" CHECK (
    "registration_mode" IN ('pre_registered', 'cimd', 'dcr')
  ),
  CONSTRAINT "mcp_oauth_client_secret_required_check" CHECK (
    "token_endpoint_auth_method" = 'none' OR "client_secret_enc" IS NOT NULL
  ),
  CONSTRAINT "mcp_oauth_client_cimd_document_check" CHECK (
    "registration_mode" <> 'cimd' OR "cimd_document_url" IS NOT NULL
  ),
  CONSTRAINT "mcp_oauth_client_id_present_check" CHECK (
    char_length(trim("client_id")) > 0
  ),
  CONSTRAINT "mcp_oauth_client_issuer_https_check" CHECK (
    "issuer" ~ '^https://'
  ),
  CONSTRAINT "mcp_oauth_client_redirect_uri_check" CHECK (
    "redirect_uri" ~ '^https://'
    OR "redirect_uri" ~ '^http://127\.0\.0\.1([:/]|$)'
    OR "redirect_uri" ~ '^http://localhost([:/]|$)'
  )
);
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "mcp_oauth_client_tenant_idx" ON "mcp_oauth_client" ("tenant_id");
--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "mcp_oauth_client_tenant_label_uniq" ON "mcp_oauth_client" ("tenant_id", "label");
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "mcp_oauth_client_tenant_issuer_idx" ON "mcp_oauth_client" ("tenant_id", "issuer");
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "mcp_authorization_server" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
  "issuer" varchar(2048) NOT NULL,
  "authorization_endpoint" varchar(2048) NOT NULL,
  "token_endpoint" varchar(2048) NOT NULL,
  "revocation_endpoint" varchar(2048),
  "registration_endpoint" varchar(2048),
  "jwks_uri" varchar(2048),
  "scopes_supported" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "code_challenge_methods_supported" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "issuer_parameter_supported" boolean NOT NULL DEFAULT false,
  "cimd_supported" boolean NOT NULL DEFAULT false,
  "id_jag_profile_supported" boolean NOT NULL DEFAULT false,
  "discovery_source" varchar(48) NOT NULL,
  "pinned_origin" varchar(512) NOT NULL,
  "prm_metadata" jsonb,
  "as_metadata" jsonb,
  "metadata_hash" varchar(64) NOT NULL,
  "discovery_conformant" boolean NOT NULL DEFAULT true,
  "discovery_error" varchar(512),
  "fetched_at" timestamptz NOT NULL DEFAULT now(),
  "drift_detected_at" timestamptz,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "mcp_authorization_server_https_check" CHECK (
    "issuer" ~ '^https://'
    AND "authorization_endpoint" ~ '^https://'
    AND "token_endpoint" ~ '^https://'
  )
);
--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "mcp_authorization_server_tenant_issuer_uniq"
  ON "mcp_authorization_server" ("tenant_id", "issuer");
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "mcp_authorization_server_tenant_drift_idx"
  ON "mcp_authorization_server" ("tenant_id", "drift_detected_at");
--> statement-breakpoint

DO $mig$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'mcp_server_oauth_client_fk' AND conrelid = 'public.mcp_server'::regclass
  ) THEN
    ALTER TABLE "mcp_server" ADD CONSTRAINT "mcp_server_oauth_client_fk"
      FOREIGN KEY ("tenant_id", "oauth_client_id")
      REFERENCES "mcp_oauth_client"("tenant_id", "id") ON DELETE RESTRICT;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'mcp_server_oauth_client_required_check' AND conrelid = 'public.mcp_server'::regclass
  ) THEN
    ALTER TABLE "mcp_server" ADD CONSTRAINT "mcp_server_oauth_client_required_check" CHECK (
      "credential_mode" <> 'per_user_oauth' OR "oauth_client_id" IS NOT NULL
    );
  END IF;
END $mig$;
