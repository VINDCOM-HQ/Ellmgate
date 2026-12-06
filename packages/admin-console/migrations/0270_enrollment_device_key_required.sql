DELETE FROM "enrollment_token"
WHERE "token_class" NOT IN ('link', 'bulk', 'bot_replica') OR "enrollment_key_enc" IS NULL;
--> statement-breakpoint

DELETE FROM "enrollment_activation"
WHERE "device_key_pub" IS NULL OR "device_key_thumbprint" IS NULL;
--> statement-breakpoint

ALTER TABLE "enrollment_token" DROP CONSTRAINT IF EXISTS "enrollment_token_class_check";
--> statement-breakpoint

ALTER TABLE "enrollment_token" ADD CONSTRAINT "enrollment_token_class_check" CHECK (
  "token_class" IN ('link', 'bulk', 'bot_replica')
  AND (
    "token_class" <> 'link'
    OR (
      "max_activations" = 1
      AND "expires_at" IS NOT NULL
      AND "expires_at" <= "created_at" + interval '11 minutes'
    )
  )
);
--> statement-breakpoint

ALTER TABLE "enrollment_token" ALTER COLUMN "token_class" DROP DEFAULT;
--> statement-breakpoint

ALTER TABLE "enrollment_token" ALTER COLUMN "enrollment_key_enc" SET NOT NULL;
--> statement-breakpoint

ALTER TABLE "enrollment_activation" ALTER COLUMN "device_key_pub" SET NOT NULL;
--> statement-breakpoint

ALTER TABLE "enrollment_activation" ALTER COLUMN "device_key_thumbprint" SET NOT NULL;
