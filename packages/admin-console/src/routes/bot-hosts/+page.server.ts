import { requireEnterprisePage } from "#lib/server/enterprise-page.ts"
import type { PageServerLoad } from "./$types"

export const load: PageServerLoad = (event) =>
  requireEnterprisePage(event, "botHosts", ["manage_ai", "view_configuration"], "Bot hosts")
