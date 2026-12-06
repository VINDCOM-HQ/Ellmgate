-- Multi-version LSP artifacts: active pin + version-unique (last-N prune in app)
ALTER TABLE "managed_lsp_artifact" ADD COLUMN IF NOT EXISTS "active" boolean NOT NULL DEFAULT false;
--> statement-breakpoint
-- Backfill, idempotent + repair-safe: promote only the newest row of each
-- (tenant, lsp, platform, arch) group that currently has no active member.
-- Re-running (the auto-migrate repair pass runs this on every boot) is a no-op
-- once a group has an active row, so it never violates the one-active index.
UPDATE "managed_lsp_artifact" a
SET "active" = true
WHERE a."active" = false
  AND NOT EXISTS (
    SELECT 1 FROM "managed_lsp_artifact" b
    WHERE b."tenant_id" = a."tenant_id" AND b."lsp_id" = a."lsp_id"
      AND b."platform" = a."platform" AND b."arch" = a."arch" AND b."active" = true
  )
  AND a."id" = (
    SELECT c."id" FROM "managed_lsp_artifact" c
    WHERE c."tenant_id" = a."tenant_id" AND c."lsp_id" = a."lsp_id"
      AND c."platform" = a."platform" AND c."arch" = a."arch"
    ORDER BY c."created_at" DESC, c."id" DESC
    LIMIT 1
  );
--> statement-breakpoint
DROP INDEX IF EXISTS "managed_lsp_artifact_platform_uniq";
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "managed_lsp_artifact_version_uniq"
  ON "managed_lsp_artifact" ("tenant_id", "lsp_id", "platform", "arch", "version");
--> statement-breakpoint
-- Exactly one active package per platform/arch
CREATE UNIQUE INDEX IF NOT EXISTS "managed_lsp_artifact_active_uniq"
  ON "managed_lsp_artifact" ("tenant_id", "lsp_id", "platform", "arch")
  WHERE "active" = true;
