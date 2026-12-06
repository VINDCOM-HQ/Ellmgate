ALTER TABLE "network_proxy_settings" DROP CONSTRAINT IF EXISTS "network_proxy_settings_trust_check";
--> statement-breakpoint
ALTER TABLE "network_proxy_settings" DROP COLUMN IF EXISTS "trusted_ca_certificates";
--> statement-breakpoint
ALTER TABLE "network_proxy_settings" DROP COLUMN IF EXISTS "share_credentials_with_tools";
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0239_network_trust_settings';
