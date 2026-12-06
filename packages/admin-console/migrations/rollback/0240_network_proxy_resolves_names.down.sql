ALTER TABLE "network_proxy_settings" DROP COLUMN IF EXISTS "proxy_resolves_names";
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0240_network_proxy_resolves_names';
