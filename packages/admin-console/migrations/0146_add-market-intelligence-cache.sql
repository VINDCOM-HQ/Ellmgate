CREATE TABLE IF NOT EXISTS "market_intelligence_cache" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL REFERENCES "tenant"("id") ON DELETE CASCADE,
	"dataset" varchar(64) NOT NULL,
	"data" jsonb NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "market_intelligence_cache_tenant_dataset_uniq" UNIQUE("tenant_id", "dataset")
);
