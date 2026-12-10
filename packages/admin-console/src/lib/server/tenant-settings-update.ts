import { z } from "zod"
import { eq } from "drizzle-orm"
import { db } from "#db"
import { tenantTable } from "#schema"
import { validationError } from "@vindcom/platform-core/http/api-error"
import { AppDefaultAgents } from "@vindcom/platform-core/schemas/app-default-agents"
import { Tenant } from "@vindcom/platform-core/schemas/tenant"
import { SWITCHABLE_BUILT_IN_AGENTS } from "#lib/agent-defaults.ts"
import { SessionTimeoutPolicy } from "#lib/session-timeout-policy.ts"
import { hideConsoleAssistantPersona, validateConsoleAssistantPersona } from "#lib/server/assistant-persona.ts"
import { decideAgentDefaults, loadAgentDefaultsState, touchesAgentDefaults } from "#lib/server/tenant-agent-defaults.ts"
import { decideSessionPolicy, readStoredSessionPolicy } from "#lib/server/tenant-session-policy.ts"

const SwitchableBuiltInAgent = z.string().refine((name) => SWITCHABLE_BUILT_IN_AGENTS.includes(name), {
  message: "Not a built-in agent that can be switched off",
})

const SLUG_IMMUTABLE_MESSAGE = "The slug cannot be changed after creation"

export const TenantSettingsUpdate = z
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

export type TenantSettingsUpdate = z.infer<typeof TenantSettingsUpdate>

export const tenantSettingsColumns = {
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

export type TenantSettingsChange = {
  readonly previous: TenantSettingsRow | null
  readonly updated: TenantSettingsRow
}

async function agentDefaultsFor(tenantId: string, body: TenantSettingsUpdate) {
  const state = await loadAgentDefaultsState(tenantId)
  if (!state) return { ok: false as const, error: "Tenant not found" }
  return decideAgentDefaults(state, body)
}

export async function selectTenantSettings(tenantId: string) {
  const [row] = await db().select(tenantSettingsColumns).from(tenantTable).where(eq(tenantTable.id, tenantId)).limit(1)
  return row ?? null
}

export type TenantSettingsRow = NonNullable<Awaited<ReturnType<typeof selectTenantSettings>>>

export async function updateTenantSettings(
  tenantId: string,
  body: TenantSettingsUpdate,
): Promise<TenantSettingsChange | null> {
  if (body.consoleAssistantPersonaName) {
    const validation = await validateConsoleAssistantPersona(tenantId, body.consoleAssistantPersonaName)
    if (!validation.ok) throw validationError("consoleAssistantPersonaName", validation.error)
  }
  const defaults = touchesAgentDefaults(body) ? await agentDefaultsFor(tenantId, body) : { ok: true as const }
  if (!defaults.ok) throw validationError("", defaults.error)
  const policy = decideSessionPolicy(await readStoredSessionPolicy(tenantId), body)
  if (!policy.ok) throw validationError("", policy.error)
  const previous = await selectTenantSettings(tenantId)
  if (body.consoleAssistantPersonaName) await hideConsoleAssistantPersona(tenantId, body.consoleAssistantPersonaName)
  const { defaultAgents: requestedDefaults, ...fields } = body
  const storedDefaults =
    requestedDefaults !== undefined && "defaultAgents" in defaults && defaults.defaultAgents
      ? { defaultAgents: defaults.defaultAgents }
      : {}
  const [updated] = await db()
    .update(tenantTable)
    .set({ ...fields, ...storedDefaults, ...policy.adjustments })
    .where(eq(tenantTable.id, tenantId))
    .returning(tenantSettingsColumns)
  return updated ? { previous, updated } : null
}
