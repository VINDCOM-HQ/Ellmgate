-- Drop the AppSec / SAST findings table. The bespoke scanner integration was
-- retired in 0054 in favour of official MCP servers; the remaining ingest
-- surface (packages/appsec, /appsec, /api/v1/appsec/findings) is now removed.
-- Guarded so the boot-time repair pass, which re-runs 0064's
-- CREATE TABLE IF NOT EXISTS, is undone again on every subsequent start.
DROP TABLE IF EXISTS "appsec_finding";
