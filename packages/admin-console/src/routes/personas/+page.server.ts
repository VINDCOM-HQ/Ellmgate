import { guardPageLoad } from "#lib/server/page-auth.ts"
import { eq } from "drizzle-orm"
import { db } from "#db"
import { agentPersonaTable, tenantTable } from "#schema"
import { requireAuth } from "#lib/server/auth.ts"
import { loadEnterprisePersonaToolCategories } from "#lib/server/enterprise-persona-defaults.ts"
import { TOOL_ACCESS_CATEGORIES } from "#lib/permission-rules.ts"
import { AppDefaultAgents } from "@vindcom/platform-core/schemas/app-default-agents"
import type { PageServerLoad } from "./$types"

export const load: PageServerLoad = async ({ request, url }) => {
  const auth = await guardPageLoad(url, () => requireAuth(request))
  const [personas, tenantRows, enterpriseToolCategories] = await Promise.all([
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
  ])

  const tenant = tenantRows[0]

  return {
    personas,
    defaultPersonaName: tenant?.defaultPersonaName ?? null,
    consoleAssistantPersonaName: tenant?.consoleAssistantPersonaName ?? null,
    disabledNativeAgents: (tenant?.disabledNativeAgents as string[] | undefined) ?? [],
    defaultAgents: AppDefaultAgents.stored(tenant?.defaultAgents),
    enterpriseToolCategories,
  }
}
