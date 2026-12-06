DO $rollback_notice$
BEGIN
  RAISE EXCEPTION '0133_drop_v05_hivemind_ci is not reversible in-place. Restore admin_console from a pre-0133 backup. The retired HiveMind v0.5 migrations are no longer shipped.';
END
$rollback_notice$;
