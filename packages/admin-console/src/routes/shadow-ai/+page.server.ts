import { requireEnterprisePage } from "#lib/server/enterprise-page.ts"
import type { PageServerLoad } from "./$types"

export const load: PageServerLoad = (event) =>
  requireEnterprisePage(event, "shadowAi", ["manage_security", "view_configuration"], "Shadow AI discovery")
