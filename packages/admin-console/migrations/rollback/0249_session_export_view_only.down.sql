ALTER TABLE "session_export_policy" ADD COLUMN IF NOT EXISTS "allow_import" boolean NOT NULL DEFAULT false;
--> statement-breakpoint
DO $mig$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'session_export_grant_values_check'
      AND conrelid = 'public.session_export_grant'::regclass
      AND pg_get_constraintdef(oid) NOT LIKE '%view_import%'
  ) THEN
    ALTER TABLE "session_export_grant" DROP CONSTRAINT "session_export_grant_values_check";
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'session_export_grant_values_check'
      AND conrelid = 'public.session_export_grant'::regclass
  ) THEN
    ALTER TABLE "session_export_grant" ADD CONSTRAINT "session_export_grant_values_check"
      CHECK (
        "subject_type" IN ('user', 'role', 'department')
        AND "access" IN ('view', 'view_import')
        AND ("subject_type" = 'department' OR "include_sub_departments" = false)
      );
  END IF;
END
$mig$;
--> statement-breakpoint

DELETE FROM "__migrations" WHERE "name" = '0249_session_export_view_only';
