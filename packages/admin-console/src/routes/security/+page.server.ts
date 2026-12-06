import { requireEnterprisePage } from "#lib/server/enterprise-page.ts"
import type { PageServerLoad } from "./$types"

export const load: PageServerLoad = (event) =>
  requireEnterprisePage(event, "basicSecretScanning", ["manage_security", "view_configuration"], "Security policies")
