DROP INDEX IF EXISTS "audit_username_hash_idx";
--> statement-breakpoint

DROP INDEX IF EXISTS "audit_pattern_fingerprint_idx";
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0295_audit_fingerprint_lookup_indexes';
