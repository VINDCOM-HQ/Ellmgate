DROP INDEX IF EXISTS "agent_reg_enrollment_user_key_idx";
--> statement-breakpoint
ALTER TABLE "agent_registration" DROP CONSTRAINT IF EXISTS "agent_registration_enrollment_user_key_id_fk";
--> statement-breakpoint
ALTER TABLE "agent_registration" DROP COLUMN IF EXISTS "enrollment_user_key_id";
--> statement-breakpoint
DROP TABLE IF EXISTS "enrollment_user_key_block";
--> statement-breakpoint
DROP TABLE IF EXISTS "enrollment_user_key";
--> statement-breakpoint
DROP FUNCTION IF EXISTS enrollment_user_key_owner_check();
--> statement-breakpoint
DROP FUNCTION IF EXISTS enrollment_deployment_check(uuid);
--> statement-breakpoint
DROP INDEX IF EXISTS "enrollment_activation_id_tenant_idx";
--> statement-breakpoint
DROP INDEX IF EXISTS "enrollment_activation_mak_idx";
--> statement-breakpoint
ALTER TABLE "enrollment_activation" DROP CONSTRAINT IF EXISTS "enrollment_activation_scope_check";
--> statement-breakpoint
ALTER TABLE "enrollment_activation" DROP CONSTRAINT IF EXISTS "enrollment_activation_user_key_cap_check";
--> statement-breakpoint
ALTER TABLE "enrollment_activation" DROP CONSTRAINT IF EXISTS "enrollment_activation_mak_check";
--> statement-breakpoint
ALTER TABLE "enrollment_activation"
  DROP COLUMN IF EXISTS "mak_pub",
  DROP COLUMN IF EXISTS "mak_thumbprint",
  DROP COLUMN IF EXISTS "mak_protection",
  DROP COLUMN IF EXISTS "mak_registered_at",
  DROP COLUMN IF EXISTS "user_key_cap",
  DROP COLUMN IF EXISTS "scope";
--> statement-breakpoint
ALTER TABLE "enrollment_token" DROP CONSTRAINT IF EXISTS "enrollment_token_mak_requirement_check";
--> statement-breakpoint
ALTER TABLE "enrollment_token" DROP COLUMN IF EXISTS "mak_requirement";
--> statement-breakpoint
ALTER TABLE "tenant" DROP CONSTRAINT IF EXISTS "tenant_user_key_settings_check";
--> statement-breakpoint
ALTER TABLE "tenant"
  DROP COLUMN IF EXISTS "require_enrolled_device",
  DROP COLUMN IF EXISTS "user_key_cap_default",
  DROP COLUMN IF EXISTS "user_key_dormant_days",
  DROP COLUMN IF EXISTS "attestation_max_age_hours";
--> statement-breakpoint
DELETE FROM "__migrations" WHERE "name" = '0222_enrollment_user_keys';
