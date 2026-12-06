ALTER TABLE "bot_revocation_event" DROP CONSTRAINT IF EXISTS "bot_revocation_event_kind_check";
--> statement-breakpoint

UPDATE "bot_revocation_event"
SET "kind" = CASE "kind"
  WHEN 'bot-host' THEN 'bot_host'
  WHEN 'bot-replica' THEN 'bot_replica'
  WHEN 'bot-epoch' THEN 'bot_epoch'
  ELSE 'user_offboarded'
END
WHERE "kind" IN ('bot-host', 'bot-replica', 'bot-epoch', 'user-offboarded');
--> statement-breakpoint

ALTER TABLE "bot_revocation_event" ADD CONSTRAINT "bot_revocation_event_kind_check" CHECK (
  ("kind" = 'bot_host' AND "bot_host_id" IS NOT NULL)
  OR ("kind" = 'bot_replica' AND "bot_host_id" IS NOT NULL AND "replica_id" IS NOT NULL AND "key_thumbprint" IS NOT NULL)
  OR ("kind" = 'bot_epoch' AND "bot_host_id" IS NOT NULL AND "epoch" > 0)
  OR ("kind" = 'user_offboarded' AND "user_id" IS NOT NULL)
);
