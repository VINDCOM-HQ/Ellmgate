ALTER TABLE "tenant" DROP COLUMN IF EXISTS "pci_mode";
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0243_tenant_pci_mode';
