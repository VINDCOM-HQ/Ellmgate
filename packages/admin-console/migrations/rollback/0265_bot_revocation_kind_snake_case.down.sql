ALTER TABLE "bot_revocation_event" DROP CONSTRAINT IF EXISTS "bot_revocation_event_kind_check";
--> statement-breakpoint

UPDATE "bot_revocation_event"
SET "kind" = CASE "kind"
  WHEN 'bot_host' THEN 'bot-host'
  WHEN 'bot_replica' THEN 'bot-replica'
  WHEN 'bot_epoch' THEN 'bot-epoch'
  ELSE 'user-offboarded'
END
WHERE "kind" IN ('bot_host', 'bot_replica', 'bot_epoch', 'user_offboarded');
--> statement-breakpoint

ALTER TABLE "bot_revocation_event" ADD CONSTRAINT "bot_revocation_event_kind_check" CHECK (
  ("kind" = 'bot-host' AND "bot_host_id" IS NOT NULL)
  OR ("kind" = 'bot-replica' AND "bot_host_id" IS NOT NULL AND "replica_id" IS NOT NULL AND "key_thumbprint" IS NOT NULL)
  OR ("kind" = 'bot-epoch' AND "bot_host_id" IS NOT NULL AND "epoch" > 0)
  OR ("kind" = 'user-offboarded' AND "user_id" IS NOT NULL)
);
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0265_bot_revocation_kind_snake_case';
