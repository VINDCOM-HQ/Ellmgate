ALTER TABLE "tenant" ADD COLUMN IF NOT EXISTS "pci_mode" boolean NOT NULL DEFAULT false;
