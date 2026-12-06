import { requireEnterprisePage } from "#lib/server/enterprise-page.ts"
import { SESSION_ACTIVITY_PERMISSIONS } from "#lib/server/observability-access.ts"
import type { PageServerLoad } from "./$types"

export const load: PageServerLoad = (event) =>
  requireEnterprisePage(event, "sessionObservability", SESSION_ACTIVITY_PERMISSIONS, "Session Activity")
