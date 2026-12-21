import { error } from "@sveltejs/kit"
import { and, eq } from "drizzle-orm"
import { db } from "#db"
import { agentPersonaTable, tenantTable } from "#schema"
import { guardPageLoad } from "#lib/server/page-auth.ts"
import { requireRole, satisfiesPermission } from "#lib/server/auth.ts"
import { getMergedPermissionFlags } from "#lib/server/department-auth.ts"
import { BuiltInHarnesses } from "#lib/server/built-in-harnesses.ts"
import { PersonaAvailabilityStore } from "#lib/server/persona-availability-store.ts"
import { loadAudienceTargets } from "#lib/server/persona-editor-data.ts"
import { EMPTY_TARGETS } from "#lib/personas/availability-form.ts"
import { BuiltInAgents } from "#lib/built-in-agents.ts"
import { PersonaActivity } from "#lib/server/persona-activity.ts"
import type { PageServerLoad } from "./$types"

export const load: PageServerLoad = async ({ request, url, params }) => {
  const auth = await guardPageLoad(url, () => requireRole(request, ["manage_ai", "view_configuration"]))
  const summary = BuiltInHarnesses.find(params.name)
  if (!summary) error(404, "Not found")
  const flags = await getMergedPermissionFlags(auth)
  const canManage = satisfiesPermission(flags, "manage_ai")
  const [availability, tenantRows, audience, keptRows, usage] = await Promise.all([
    PersonaAvailabilityStore.byName(auth.tenantId),
    db()
      .select({ disabledNativeAgents: tenantTable.disabledNativeAgents })
      .from(tenantTable)
      .where(eq(tenantTable.id, auth.tenantId))
      .limit(1),
    canManage ? loadAudienceTargets(auth.tenantId) : Promise.resolve(EMPTY_TARGETS),
    BuiltInAgents.hasRow(summary.name)
      ? Promise.resolve([])
      : db()
          .select({ id: agentPersonaTable.id })
          .from(agentPersonaTable)
          .where(and(eq(agentPersonaTable.tenantId, auth.tenantId), eq(agentPersonaTable.name, summary.name)))
          .limit(1),
    PersonaActivity.usage(auth, flags, summary.name),
  ])
  return {
    summary,
    availability: availability.get(summary.name) ?? null,
    switchedOff: (tenantRows[0]?.disabledNativeAgents ?? []).includes(summary.name),
    canManage,
    audience,
    keptCopyId: keptRows[0]?.id ?? null,
    usage,
  }
}
