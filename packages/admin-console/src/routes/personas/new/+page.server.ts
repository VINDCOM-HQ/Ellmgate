import { guardPageLoad } from "#lib/server/page-auth.ts"
import { requireRole } from "#lib/server/auth.ts"
import { loadEnterprisePersonaToolCategories } from "#lib/server/enterprise-persona-defaults.ts"
import { loadPersonaEditorData } from "#lib/server/persona-editor-data.ts"
import { TOOL_ACCESS_CATEGORIES } from "#lib/permission-rules.ts"
import type { PageServerLoad } from "./$types"

export const load: PageServerLoad = async ({ request, url }) => {
  const auth = await guardPageLoad(url, () => requireRole(request, "manage_ai"))
  const [enterpriseToolCategories, options] = await Promise.all([
    loadEnterprisePersonaToolCategories(TOOL_ACCESS_CATEGORIES.map((category) => category.id)),
    loadPersonaEditorData(auth.tenantId),
  ])
  return { enterpriseToolCategories, options }
}
