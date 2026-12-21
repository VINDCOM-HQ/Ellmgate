import { z } from "zod"
import { guardPageLoad } from "#lib/server/page-auth.ts"
import { requireRole } from "#lib/server/auth.ts"
import { getMergedPermissionFlags } from "#lib/server/department-auth.ts"
import { loadEnterprisePersonaToolCategories } from "#lib/server/enterprise-persona-defaults.ts"
import { loadPersonaEditorData } from "#lib/server/persona-editor-data.ts"
import { PersonaActivity } from "#lib/server/persona-activity.ts"
import { PersonaTriggerResults } from "#lib/server/persona-trigger-results.ts"
import { TOOL_ACCESS_CATEGORIES } from "#lib/permission-rules.ts"
import type { AuthContext } from "#lib/server/auth.ts"
import type { PageServerLoad } from "./$types"

async function activityFor(auth: AuthContext, request: Request, rawId: string | undefined) {
  const id = z.uuid().safeParse(rawId)
  if (!id.success) return null
  const persona = await PersonaTriggerResults.personaFor(auth.tenantId, id.data)
  if (!persona) return null
  const flags = await getMergedPermissionFlags(auth)
  const [usage, triggers] = await Promise.all([
    PersonaActivity.usage(auth, flags, persona.name),
    PersonaActivity.triggers(auth, request, flags, persona.harness, id.data),
  ])
  return usage || triggers ? { name: persona.name, usage, triggers } : null
}

export const load: PageServerLoad = async ({ request, url, params }) => {
  const auth = await guardPageLoad(url, () => requireRole(request, "manage_ai"))
  const [enterpriseToolCategories, options, activity] = await Promise.all([
    loadEnterprisePersonaToolCategories(TOOL_ACCESS_CATEGORIES.map((category) => category.id)),
    loadPersonaEditorData(auth.tenantId),
    activityFor(auth, request, params.id),
  ])
  return { enterpriseToolCategories, options, activity }
}
