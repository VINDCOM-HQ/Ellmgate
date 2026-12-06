ALTER TABLE "enrollment_activation" ALTER COLUMN "device_key_thumbprint" DROP NOT NULL;
--> statement-breakpoint

ALTER TABLE "enrollment_activation" ALTER COLUMN "device_key_pub" DROP NOT NULL;
--> statement-breakpoint

ALTER TABLE "enrollment_token" ALTER COLUMN "enrollment_key_enc" DROP NOT NULL;
--> statement-breakpoint

ALTER TABLE "enrollment_token" ALTER COLUMN "token_class" SET DEFAULT 'legacy';
--> statement-breakpoint

ALTER TABLE "enrollment_token" DROP CONSTRAINT IF EXISTS "enrollment_token_class_check";
--> statement-breakpoint

ALTER TABLE "enrollment_token" ADD CONSTRAINT "enrollment_token_class_check" CHECK (
  "token_class" IN ('link', 'bulk', 'legacy', 'bot_replica')
  AND ("token_class" = 'legacy' OR "enrollment_key_enc" IS NOT NULL)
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

DELETE FROM "__migrations" WHERE "name" = '0270_enrollment_device_key_required';
