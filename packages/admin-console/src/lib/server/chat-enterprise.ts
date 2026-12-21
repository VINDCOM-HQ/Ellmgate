import { nowMs } from "@vindcom/admin-console-core/clock"
import { and, eq } from "drizzle-orm"
import { db } from "#db"
import { tenantTable, agentPersonaTable } from "#schema"
import { ApiError } from "#lib/server/api-utils.ts"
import { evaluateTokenLimits } from "#lib/server/token-limit-evaluator.ts"
import { getEffectiveLicense } from "#lib/server/license-enforcement.ts"
import { getEffectiveLicenseContext, hasLicenseFeature } from "#lib/server/license-features.ts"
import { calculateCostMicroCents } from "#lib/server/usage-cost.ts"
import { PersonaRouting } from "@vindcom/platform-core/agent-persona/routing"
import { EditionLimitState } from "#lib/server/edition-limit-state.ts"

export { calculateCostMicroCents }

const REFUSED_LICENSE_MESSAGES: Readonly<Record<string, string>> = {
  expired: "The licence has expired. Contact your administrator.",
  suspended: "The licence is not active. Contact your administrator.",
  revoked: "The licence is not active. Contact your administrator.",
}

export async function enforceLicense(tenantId: string): Promise<void> {
  const license = await getEffectiveLicense(tenantId)
  const message = REFUSED_LICENSE_MESSAGES[license.status]
  if (message === undefined) return
  throw new ApiError(403, message, "license_required", { details: { licenseStatus: license.status } })
}

export async function enforceTenantEnabled(tenantId: string): Promise<{ defaultPersonaName: string | null }> {
  const [tenant] = await db()
    .select({
      enabled: tenantTable.enabled,
      defaultPersonaName: tenantTable.defaultPersonaName,
    })
    .from(tenantTable)
    .where(eq(tenantTable.id, tenantId))
    .limit(1)

  if (!tenant) {
    throw new ApiError(404, "Tenant not found")
  }
  if (!tenant.enabled) {
    throw new ApiError(403, "This organisation is disabled. Contact your administrator.", "tenant_disabled")
  }

  return { defaultPersonaName: tenant.defaultPersonaName }
}

export async function enforceUsageLimits(
  tenantId: string,
  userId: string,
  matchedRoleIds: string[],
  departmentId?: string | null,
): Promise<void> {
  const now = new Date(nowMs())
  const evaluation = await evaluateTokenLimits(
    { tenantId, userId, roleIds: matchedRoleIds, departmentId: departmentId ?? null },
    now,
  )
  if (evaluation.blocking) {
    const { name, kind, blockedUntil } = evaluation.blocking
    throw new ApiError(429, "Usage limit reached", "quota_exceeded", {
      details: { limit: { name, kind, blockedUntil } },
      retryAfterSeconds: secondsUntil(blockedUntil, now),
    })
  }
}

function secondsUntil(blockedUntil: string | null, now: Date): number | undefined {
  if (!blockedUntil) return undefined
  const until = Date.parse(blockedUntil)
  if (!Number.isFinite(until)) return undefined
  return Math.max(1, Math.ceil((until - now.getTime()) / 1000))
}

type ModelRef = PersonaRouting.ModelRef

type RoutingRuleInfo = PersonaRouting.Rule

interface PersonaInfo {
  prompt: string
  modelStrategy: string
  model: ModelRef | null
  routingRules: RoutingRuleInfo[]
  permission: Record<string, unknown>
}

async function loadPersona(tenantId: string, agentName: string): Promise<PersonaInfo | null> {
  if (!agentName || agentName === "assistant") return null

  const [persona] = await db()
    .select({
      prompt: agentPersonaTable.prompt,
      modelStrategy: agentPersonaTable.modelStrategy,
      model: agentPersonaTable.model,
      routingRules: agentPersonaTable.routingRules,
      permission: agentPersonaTable.permission,
    })
    .from(agentPersonaTable)
    .where(
      and(
        eq(agentPersonaTable.tenantId, tenantId),
        eq(agentPersonaTable.name, agentName),
        eq(agentPersonaTable.enabled, true),
        EditionLimitState.excludingPersonas(await EditionLimitState.pausedPersonaIds(tenantId)),
      ),
    )
    .limit(1)

  if (!persona) return null

  return {
    prompt: persona.prompt,
    modelStrategy: persona.modelStrategy,
    model: persona.model,
    routingRules: (persona.routingRules ?? []) as RoutingRuleInfo[],
    permission: persona.permission as Record<string, unknown>,
  }
}

export async function loadPersonaPrompt(tenantId: string, agentName: string): Promise<string | null> {
  const persona = await loadPersona(tenantId, agentName)
  return persona?.prompt ?? null
}

export async function enforcePersonaPermission(
  tenantId: string,
  agentName: string,
  matchedRoleIds: string[],
): Promise<void> {
  const persona = await loadPersona(tenantId, agentName)
  if (!persona) return

  const perm = persona.permission
  if (!perm || Object.keys(perm).length === 0) return

  const allowedRoleIds = perm.allowedRoleIds as string[] | undefined
  if (allowedRoleIds && allowedRoleIds.length > 0) {
    if (!allowedRoleIds.some((rid) => matchedRoleIds.includes(rid))) {
      throw new ApiError(403, "You do not have access to this persona", "forbidden", {
        details: { persona: agentName },
      })
    }
  }
}

export async function resolvePersonaModel(
  tenantId: string,
  agentName: string,
  messageText?: string,
): Promise<{ providerId: string; modelId: string } | null> {
  const persona = await loadPersona(tenantId, agentName)
  if (!persona) return null

  if (persona.modelStrategy !== "fixed" && persona.modelStrategy !== "routed") {
    return null
  }

  if (persona.modelStrategy === "routed" && messageText && persona.routingRules.length > 0) {
    const routed = PersonaRouting.route(persona.routingRules, { text: messageText, agentMode: "primary" })
    if (routed) return routed
  }

  return persona.model
}

export async function buildSystemPrompts(
  tenantId: string,
  agentName: string,
  userSystemPrompt?: string,
): Promise<string[]> {
  const prompts: string[] = []

  const personaPrompt = await loadPersonaPrompt(tenantId, agentName)
  if (personaPrompt) {
    prompts.push(personaPrompt)
  }

  if (userSystemPrompt) {
    prompts.push(userSystemPrompt)
  }

  return prompts
}
