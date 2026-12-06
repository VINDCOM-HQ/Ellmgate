ALTER TABLE "tenant" ALTER COLUMN "audit_signing_key_enc" DROP NOT NULL;
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0273_tenant_audit_signing_key_required';
