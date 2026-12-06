ALTER TABLE "network_proxy_settings" ADD COLUMN IF NOT EXISTS "proxy_resolves_names" boolean NOT NULL DEFAULT false;
