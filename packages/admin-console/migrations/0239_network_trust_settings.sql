ALTER TABLE "network_proxy_settings" ADD COLUMN IF NOT EXISTS "share_credentials_with_tools" boolean NOT NULL DEFAULT false;
--> statement-breakpoint
ALTER TABLE "network_proxy_settings" ADD COLUMN IF NOT EXISTS "trusted_ca_certificates" jsonb NOT NULL DEFAULT '[]'::jsonb;
--> statement-breakpoint

DO $mig$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'network_proxy_settings_trust_check') THEN
    ALTER TABLE "network_proxy_settings" ADD CONSTRAINT "network_proxy_settings_trust_check"
      CHECK (
        jsonb_typeof("trusted_ca_certificates") = 'array'
        AND jsonb_array_length("trusted_ca_certificates") <= 10
        AND octet_length("trusted_ca_certificates"::text) <= 200000
      );
  END IF;
END
$mig$;
