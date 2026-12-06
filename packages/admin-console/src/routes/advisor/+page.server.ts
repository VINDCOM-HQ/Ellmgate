import { requireEnterprisePage } from "#lib/server/enterprise-page.ts"
import type { PageServerLoad } from "./$types"

export const load: PageServerLoad = (event) =>
  requireEnterprisePage(event, "advisor", ["manage_security", "view_configuration"], "Advisor")
