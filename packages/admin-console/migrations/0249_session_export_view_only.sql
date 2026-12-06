DO $mig$
BEGIN
  PERFORM set_config('app.rls_bypass', 'true', true);

  UPDATE "session_export_grant"
  SET "access" = 'view'
  WHERE "access" <> 'view';
END $mig$;
--> statement-breakpoint
DO $mig$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'session_export_grant_values_check'
      AND conrelid = 'public.session_export_grant'::regclass
      AND pg_get_constraintdef(oid) LIKE '%view_import%'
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
        AND "access" = 'view'
        AND ("subject_type" = 'department' OR "include_sub_departments" = false)
      );
  END IF;
END
$mig$;
--> statement-breakpoint
ALTER TABLE "session_export_policy" DROP COLUMN IF EXISTS "allow_import";
