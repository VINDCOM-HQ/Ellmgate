import { z } from "zod"
import { eq } from "drizzle-orm"
import { db } from "#db"
import { tenantTable } from "#schema"
import { requireAuth, requireRole } from "#lib/server/auth.ts"
import { auditLog } from "#lib/server/audit.ts"
import { parseBody, handleError, apiErrorResponse } from "#lib/server/api-utils.ts"
import { ConfigPublisher } from "#lib/server/config-publisher.ts"
import { validateConsoleAssistantPersona, hideConsoleAssistantPersona } from "#lib/server/assistant-persona.ts"
import { decideAgentDefaults, loadAgentDefaultsState, touchesAgentDefaults } from "#lib/server/tenant-agent-defaults.ts"
import { SWITCHABLE_BUILT_IN_AGENTS } from "#lib/agent-defaults.ts"
import { Tenant } from "@vindcom/platform-core/schemas/tenant"
import { AppDefaultAgents } from "@vindcom/platform-core/schemas/app-default-agents"
import { decideSessionPolicy, readStoredSessionPolicy } from "./tenant-pci-policy"
import { readStoredTenantEnabled, tenantChangeAudit } from "./tenant-change-audit"
import { SessionTimeoutPolicy } from "#lib/session-timeout-policy.ts"
import type { RequestHandler } from "./$types"
import { validationError } from "@vindcom/platform-core/http/api-error"

const SwitchableBuiltInAgent = z.string().refine((name) => SWITCHABLE_BUILT_IN_AGENTS.includes(name), {
  message: "Not a built-in agent that can be switched off",
})

const SLUG_IMMUTABLE_MESSAGE = "The slug cannot be changed after creation"

const updateTenantSchema = z
  .strictObject({
    name: z.string().min(1).max(255),
    slug: z.never({ error: SLUG_IMMUTABLE_MESSAGE }),
    enabled: z.boolean(),
    configTtlHours: z.number().int().min(1).max(8760),
    consoleIdleTimeoutMinutes: Tenant.IdleTimeoutMinutes,
    consoleAbsoluteTimeoutHours: SessionTimeoutPolicy.AbsoluteTimeoutHours,
    agentIdleTimeoutMinutes: Tenant.IdleTimeoutMinutes,
    agentAbsoluteTimeoutHours: SessionTimeoutPolicy.AbsoluteTimeoutHours,
    pciMode: z.boolean(),
    defaultPersonaName: AppDefaultAgents.AgentName.nullable(),
    consoleAssistantPersonaName: AppDefaultAgents.AgentName.nullable(),
    disabledNativeAgents: z.array(SwitchableBuiltInAgent).max(SWITCHABLE_BUILT_IN_AGENTS.length),
    defaultAgents: AppDefaultAgents.Update,
  })
  .partial()

const tenantSettingsColumns = {
  id: tenantTable.id,
  name: tenantTable.name,
  slug: tenantTable.slug,
  entraDirectoryId: tenantTable.entraDirectoryId,
  enabled: tenantTable.enabled,
  configTtlHours: tenantTable.configTtlHours,
  consoleIdleTimeoutMinutes: tenantTable.consoleIdleTimeoutMinutes,
  consoleAbsoluteTimeoutHours: tenantTable.consoleAbsoluteTimeoutHours,
  agentIdleTimeoutMinutes: tenantTable.agentIdleTimeoutMinutes,
  agentAbsoluteTimeoutHours: tenantTable.agentAbsoluteTimeoutHours,
  pciMode: tenantTable.pciMode,
  defaultPersonaName: tenantTable.defaultPersonaName,
  consoleAssistantPersonaName: tenantTable.consoleAssistantPersonaName,
  disabledNativeAgents: tenantTable.disabledNativeAgents,
  defaultAgents: tenantTable.defaultAgents,
  createdAt: tenantTable.createdAt,
  updatedAt: tenantTable.updatedAt,
}

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireAuth(request)

    const [tenant] = await db()
      .select(tenantSettingsColumns)
      .from(tenantTable)
      .where(eq(tenantTable.id, auth.tenantId))
      .limit(1)

    if (!tenant) {
      return apiErrorResponse({ status: 404, message: "Tenant not found" })
    }
    return Response.json({ data: { ...tenant, defaultAgents: AppDefaultAgents.stored(tenant.defaultAgents) } })
  } catch (e) {
    return handleError(e)
  }
}

export const PATCH: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_platform")
    const body = await parseBody(request, updateTenantSchema)

    if (body.consoleAssistantPersonaName) {
      const validation = await validateConsoleAssistantPersona(auth.tenantId, body.consoleAssistantPersonaName)
      if (!validation.ok) {
        throw validationError("consoleAssistantPersonaName", validation.error)
      }
    }

    const defaults = touchesAgentDefaults(body) ? await agentDefaultsFor(auth.tenantId, body) : { ok: true as const }
    if (!defaults.ok) {
      throw validationError("", defaults.error)
    }

    const policy = decideSessionPolicy(await readStoredSessionPolicy(auth.tenantId), body)
    if (!policy.ok) {
      throw validationError("", policy.error)
    }

    const enabledBefore = body.enabled === undefined ? undefined : await readStoredTenantEnabled(auth.tenantId)

    if (body.consoleAssistantPersonaName) {
      await hideConsoleAssistantPersona(auth.tenantId, body.consoleAssistantPersonaName)
    }

    const { defaultAgents: requestedDefaults, ...fields } = body
    const storedDefaults =
      requestedDefaults !== undefined && "defaultAgents" in defaults && defaults.defaultAgents
        ? { defaultAgents: defaults.defaultAgents }
        : {}
    const [updated] = await db()
      .update(tenantTable)
      .set({ ...fields, ...storedDefaults, ...policy.adjustments })
      .where(eq(tenantTable.id, auth.tenantId))
      .returning(tenantSettingsColumns)

    if (!updated) {
      return apiErrorResponse({ status: 404, message: "Tenant not found" })
    }

    await auditLog(auth, request, 200, tenantChangeAudit(auth.tenantId, body, enabledBefore))
    ConfigPublisher.publishConfigChanged(auth.tenantId, "tenant")
    return Response.json({ data: updated })
  } catch (e) {
    return handleError(e)
  }
}

async function agentDefaultsFor(tenantId: string, body: z.infer<typeof updateTenantSchema>) {
  const state = await loadAgentDefaultsState(tenantId)
  if (!state) return { ok: false as const, error: "Tenant not found" }
  return decideAgentDefaults(state, body)
}
