import { requireEnterprisePage } from "#lib/server/enterprise-page.ts"
import type { PageServerLoad } from "./$types"

export const load: PageServerLoad = (event) =>
  requireEnterprisePage(event, "siemExport", ["view_observability_dashboards", "view_operational_logs"], "Trace")
