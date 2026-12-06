import { and, eq } from "drizzle-orm"
import { db } from "#db"
import { agentPersonaTable, llmConfigTable, tenantTable } from "#schema"
import type { AuthContext } from "#lib/server/auth.ts"
import { roleSubjectOf } from "#lib/server/role-subject.ts"
import { ApiError } from "#lib/server/api-utils.ts"
import { enforcePersonaPermission, resolvePersonaModel } from "#lib/server/chat-enterprise.ts"

export type ConsoleAssistantBlockReason = "not_configured" | "misconfigured" | "no_permission" | "no_model"

export type ConsoleAssistantReady = {
  ready: true
  personaName: string
  providerId: string
  modelId: string
}

export type ConsoleAssistantBlocked = {
  ready: false
  reason: ConsoleAssistantBlockReason
}

export type ConsoleAssistantResolution = ConsoleAssistantReady | ConsoleAssistantBlocked

export const CONSOLE_ASSISTANT_NOT_CONFIGURED_MESSAGE =
  "Console assistant is not configured. An admin must assign a persona in Console Assistant settings."

export type ConsoleAssistantRefusalCode = `assistant_${ConsoleAssistantBlockReason}`

const CONSOLE_ASSISTANT_REFUSALS: Readonly<
  Record<ConsoleAssistantBlockReason, { readonly status: 403 | 503; readonly message: string }>
> = {
  not_configured: { status: 503, message: CONSOLE_ASSISTANT_NOT_CONFIGURED_MESSAGE },
  misconfigured: { status: 503, message: "The console assistant persona is missing, disabled or misconfigured." },
  no_permission: { status: 403, message: "You do not have access to the console assistant persona." },
  no_model: { status: 503, message: "The console assistant persona has no model available to you." },
}

export function consoleAssistantRefusalCode(reason: ConsoleAssistantBlockReason): ConsoleAssistantRefusalCode {
  return `assistant_${reason}`
}

export type ConsoleAssistantPersonaValidation = { ok: true } | { ok: false; error: string }

export async function validateConsoleAssistantPersona(
  tenantId: string,
  personaName: string,
): Promise<ConsoleAssistantPersonaValidation> {
  const [persona] = await db()
    .select({
      id: agentPersonaTable.id,
      mode: agentPersonaTable.mode,
      enabled: agentPersonaTable.enabled,
      modelStrategy: agentPersonaTable.modelStrategy,
    })
    .from(agentPersonaTable)
    .where(and(eq(agentPersonaTable.tenantId, tenantId), eq(agentPersonaTable.name, personaName)))
    .limit(1)

  if (!persona || !persona.enabled) {
    return { ok: false, error: `Persona "${personaName}" not found or is disabled` }
  }
  if (persona.mode === "subagent") {
    return { ok: false, error: `Persona "${personaName}" is a sub-agent and cannot be assigned` }
  }
  if (persona.modelStrategy === "inherit" || persona.modelStrategy === "user_choice") {
    return {
      ok: false,
      error: `Persona "${personaName}" must use a fixed or routed model strategy for the console assistant`,
    }
  }
  return { ok: true }
}

export async function getConsoleAssistantPersonaName(tenantId: string): Promise<string | null> {
  const [tenant] = await db()
    .select({ consoleAssistantPersonaName: tenantTable.consoleAssistantPersonaName })
    .from(tenantTable)
    .where(eq(tenantTable.id, tenantId))
    .limit(1)
  return tenant?.consoleAssistantPersonaName ?? null
}

export async function getConsoleAssistantExcludeNames(tenantId: string): Promise<ReadonlySet<string>> {
  const name = await getConsoleAssistantPersonaName(tenantId)
  return name ? new Set([name]) : new Set()
}

export async function assertPersonaNotConsoleAssistant(tenantId: string, personaName: string): Promise<void> {
  const assigned = await getConsoleAssistantPersonaName(tenantId)
  if (assigned && assigned === personaName) {
    throw new ApiError(404, "persona not found")
  }
}

export async function hideConsoleAssistantPersona(tenantId: string, personaName: string): Promise<void> {
  await db()
    .update(agentPersonaTable)
    .set({ hidden: true })
    .where(and(eq(agentPersonaTable.tenantId, tenantId), eq(agentPersonaTable.name, personaName)))
}

export async function clearConsoleAssistantPersonaIfMatches(tenantId: string, personaName: string): Promise<void> {
  const current = await getConsoleAssistantPersonaName(tenantId)
  if (current !== personaName) return
  await db().update(tenantTable).set({ consoleAssistantPersonaName: null }).where(eq(tenantTable.id, tenantId))
}

export async function resolveConsoleAssistant(
  auth: AuthContext,
  matchedRoleIds: string[],
  messageText?: string,
  options?: { bypassUserAccessChecks?: boolean },
): Promise<ConsoleAssistantResolution> {
  const bypassUserAccessChecks = options?.bypassUserAccessChecks === true
  const personaName = await getConsoleAssistantPersonaName(auth.tenantId)
  if (!personaName) {
    return {
      ready: false,
      reason: "not_configured",
    }
  }

  const [persona] = await db()
    .select({ id: agentPersonaTable.id, enabled: agentPersonaTable.enabled, mode: agentPersonaTable.mode })
    .from(agentPersonaTable)
    .where(and(eq(agentPersonaTable.tenantId, auth.tenantId), eq(agentPersonaTable.name, personaName)))
    .limit(1)

  if (!persona || !persona.enabled || persona.mode === "subagent") {
    return {
      ready: false,
      reason: "misconfigured",
    }
  }

  if (!bypassUserAccessChecks) {
    try {
      await enforcePersonaPermission(auth.tenantId, personaName, matchedRoleIds)
    } catch {
      return {
        ready: false,
        reason: "no_permission",
      }
    }
  }

  const personaModel = await resolvePersonaModel(auth.tenantId, personaName, messageText)
  if (!personaModel) {
    return {
      ready: false,
      reason: "no_model",
    }
  }

  const [llmConfig] = await db()
    .select()
    .from(llmConfigTable)
    .where(
      and(
        eq(llmConfigTable.tenantId, auth.tenantId),
        eq(llmConfigTable.providerId, personaModel.providerId),
        eq(llmConfigTable.modelId, personaModel.modelId),
        eq(llmConfigTable.enabled, true),
      ),
    )
    .limit(1)

  if (!llmConfig) {
    return {
      ready: false,
      reason: "no_model",
    }
  }

  const allowedRoles = (llmConfig.allowedRoleIds ?? []) as string[]
  if (
    !bypassUserAccessChecks &&
    allowedRoles.length > 0 &&
    !allowedRoles.some((roleId) => matchedRoleIds.includes(roleId))
  ) {
    return {
      ready: false,
      reason: "no_model",
    }
  }

  return {
    ready: true,
    personaName,
    providerId: personaModel.providerId,
    modelId: personaModel.modelId,
  }
}

export function assertConsoleAssistantReady(resolution: ConsoleAssistantResolution): ConsoleAssistantReady {
  if (!resolution.ready) {
    const refusal = CONSOLE_ASSISTANT_REFUSALS[resolution.reason]
    throw new ApiError(refusal.status, refusal.message, consoleAssistantRefusalCode(resolution.reason))
  }
  return resolution
}

export async function resolveMatchedRoleIds(auth: AuthContext): Promise<string[]> {
  const { resolveMatchedRoleIdsForSubject } = await import("#lib/server/subject-role-resolution.ts")
  return resolveMatchedRoleIdsForSubject({
    tenantId: auth.tenantId,
    subjectId: roleSubjectOf(auth),
    groups: auth.roles,
  })
}
