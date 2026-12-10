CREATE INDEX IF NOT EXISTS "audit_pattern_fingerprint_idx"
  ON "audit_trail" ("tenant_id", (("details" -> 'eventDetails') ->> 'pattern'))
  WHERE (("details" -> 'eventDetails') ->> 'pattern') IS NOT NULL;
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "audit_username_hash_idx"
  ON "audit_trail" ("tenant_id", ("details" ->> 'usernameHash'))
  WHERE ("details" ->> 'usernameHash') IS NOT NULL;
