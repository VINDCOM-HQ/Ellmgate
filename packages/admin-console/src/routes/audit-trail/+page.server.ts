import { AUDIT_TRAIL_VIEW_PERMISSIONS } from "#lib/access-permissions.ts"
import { requireEnterprisePage } from "#lib/server/enterprise-page.ts"
import type { PageServerLoad } from "./$types"

export const load: PageServerLoad = (event) =>
  requireEnterprisePage(event, "auditTrail", AUDIT_TRAIL_VIEW_PERMISSIONS, "Audit Trail")
