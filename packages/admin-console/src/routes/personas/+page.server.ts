import { guardPageLoad } from "#lib/server/page-auth.ts"
import { eq } from "drizzle-orm"
import { db } from "#db"
import { agentPersonaTable, tenantTable } from "#schema"
import { requireAuth, satisfiesPermission } from "#lib/server/auth.ts"
import { getMergedPermissionFlags } from "#lib/server/department-auth.ts"
import { loadEnterprisePersonaToolCategories } from "#lib/server/enterprise-persona-defaults.ts"
import { PersonaAvailabilityStore } from "#lib/server/persona-availability-store.ts"
import { ImprovementTargetingStore } from "#lib/server/improvement-targeting-store.ts"
import { PersonaActivity } from "#lib/server/persona-activity.ts"
import { loadAudienceTargets } from "#lib/server/persona-editor-data.ts"
import { EMPTY_TARGETS } from "#lib/personas/availability-form.ts"
import { TOOL_ACCESS_CATEGORIES } from "#lib/permission-rules.ts"
import { AppDefaultAgents } from "@vindcom/platform-core/schemas/app-default-agents"
import type { PageServerLoad } from "./$types"

export const load: PageServerLoad = async ({ request, url }) => {
  const auth = await guardPageLoad(url, () => requireAuth(request))
  const flags = await getMergedPermissionFlags(auth)
  const canManage = satisfiesPermission(flags, "manage_ai")
  const [personas, tenantRows, enterpriseToolCategories, availability, improvementPolicy, audience, spend] = await Promise.all([
    db().select().from(agentPersonaTable).where(eq(agentPersonaTable.tenantId, auth.tenantId)),
    db()
      .select({
        defaultPersonaName: tenantTable.defaultPersonaName,
        consoleAssistantPersonaName: tenantTable.consoleAssistantPersonaName,
        disabledNativeAgents: tenantTable.disabledNativeAgents,
        defaultAgents: tenantTable.defaultAgents,
      })
      .from(tenantTable)
      .where(eq(tenantTable.id, auth.tenantId))
      .limit(1),
    loadEnterprisePersonaToolCategories(TOOL_ACCESS_CATEGORIES.map((category) => category.id)),
    PersonaAvailabilityStore.byName(auth.tenantId),
    ImprovementTargetingStore.read(auth.tenantId),
    canManage ? loadAudienceTargets(auth.tenantId) : Promise.resolve(EMPTY_TARGETS),
    PersonaActivity.spendByPersona(auth, flags),
  ])

  const tenant = tenantRows[0]

  return {
    personas,
    defaultPersonaName: tenant?.defaultPersonaName ?? null,
    consoleAssistantPersonaName: tenant?.consoleAssistantPersonaName ?? null,
    disabledNativeAgents: (tenant?.disabledNativeAgents as string[] | undefined) ?? [],
    defaultAgents: AppDefaultAgents.stored(tenant?.defaultAgents),
    enterpriseToolCategories,
    availability: Object.fromEntries(availability),
    improvementPolicy,
    audience,
    spend,
    canManage,
    canSwitch: satisfiesPermission(flags, "manage_platform"),
  }
}
