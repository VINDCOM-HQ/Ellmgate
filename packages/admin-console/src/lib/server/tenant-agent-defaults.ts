import { eq } from "drizzle-orm"
import { db } from "#db"
import { agentPersonaTable, tenantTable } from "#schema"
import { AppDefaultAgents } from "@vindcom/platform-core/schemas/app-default-agents"
import { isAssignableDefault, type DefaultCandidate } from "#lib/agent-defaults.ts"

export type AgentDefaultsState = {
  readonly defaultPersonaName: string | null
  readonly consoleAssistantPersonaName: string | null
  readonly disabledNativeAgents: readonly string[]
  readonly defaultAgents: AppDefaultAgents.Settings
  readonly personas: readonly DefaultCandidate[]
}

export type AgentDefaultsChange = {
  readonly defaultPersonaName?: string | null
  readonly consoleAssistantPersonaName?: string | null
  readonly disabledNativeAgents?: readonly string[]
  readonly defaultAgents?: AppDefaultAgents.Update
}

export type AgentDefaultsDecision =
  | { readonly ok: true; readonly defaultAgents?: AppDefaultAgents.Settings }
  | { readonly ok: false; readonly error: string }

function refused(error: string): AgentDefaultsDecision {
  return { ok: false, error }
}

function requestedNames(change: AgentDefaultsChange): { label: string; name: string }[] {
  const apps = AppDefaultAgents.APPS.flatMap((app) => {
    const name = change.defaultAgents?.[app]
    return name ? [{ label: AppDefaultAgents.LABELS[app], name }] : []
  })
  const fallback = change.defaultPersonaName ? [{ label: "the organisation", name: change.defaultPersonaName }] : []
  return [...fallback, ...apps]
}

function namedDefaults(
  defaultAgents: AppDefaultAgents.Settings,
  fallback: string | null,
): { label: string; name: string }[] {
  const apps = AppDefaultAgents.APPS.flatMap((app) => {
    const name = defaultAgents[app]
    return name ? [{ label: AppDefaultAgents.LABELS[app], name }] : []
  })
  return fallback ? [{ label: "the organisation", name: fallback }, ...apps] : apps
}

export function decideAgentDefaults(state: AgentDefaultsState, change: AgentDefaultsChange): AgentDefaultsDecision {
  const disabled = change.disabledNativeAgents ?? state.disabledNativeAgents
  const assistant =
    change.consoleAssistantPersonaName !== undefined
      ? change.consoleAssistantPersonaName
      : state.consoleAssistantPersonaName
  const nextDefaults = change.defaultAgents
    ? AppDefaultAgents.apply(state.defaultAgents, change.defaultAgents)
    : state.defaultAgents
  const nextFallback = change.defaultPersonaName !== undefined ? change.defaultPersonaName : state.defaultPersonaName

  const invalid = requestedNames(change).find(
    (entry) => !isAssignableDefault(entry.name, state.personas, disabled, assistant),
  )
  if (invalid) {
    return refused(
      `"${invalid.name}" cannot be the default agent for ${invalid.label}: it must be an enabled primary agent or persona`,
    )
  }

  if (change.disabledNativeAgents) {
    const stranded = namedDefaults(nextDefaults, nextFallback).find((entry) => disabled.includes(entry.name))
    if (stranded) {
      return refused(
        `"${stranded.name}" is the default agent for ${stranded.label}; choose another default before disabling it`,
      )
    }
  }

  return change.defaultAgents ? { ok: true, defaultAgents: nextDefaults } : { ok: true }
}

export async function loadAgentDefaultsState(tenantId: string): Promise<AgentDefaultsState | null> {
  const [tenantRows, personas] = await Promise.all([
    db()
      .select({
        defaultPersonaName: tenantTable.defaultPersonaName,
        consoleAssistantPersonaName: tenantTable.consoleAssistantPersonaName,
        disabledNativeAgents: tenantTable.disabledNativeAgents,
        defaultAgents: tenantTable.defaultAgents,
      })
      .from(tenantTable)
      .where(eq(tenantTable.id, tenantId))
      .limit(1),
    db()
      .select({ name: agentPersonaTable.name, mode: agentPersonaTable.mode, enabled: agentPersonaTable.enabled })
      .from(agentPersonaTable)
      .where(eq(agentPersonaTable.tenantId, tenantId)),
  ])
  const tenant = tenantRows[0]
  if (!tenant) return null
  return {
    defaultPersonaName: tenant.defaultPersonaName,
    consoleAssistantPersonaName: tenant.consoleAssistantPersonaName,
    disabledNativeAgents: tenant.disabledNativeAgents ?? [],
    defaultAgents: AppDefaultAgents.stored(tenant.defaultAgents),
    personas: personas.map((persona) => ({ name: persona.name, mode: persona.mode, enabled: persona.enabled })),
  }
}

export function touchesAgentDefaults(change: AgentDefaultsChange): boolean {
  return (
    change.defaultAgents !== undefined ||
    change.disabledNativeAgents !== undefined ||
    (change.defaultPersonaName !== undefined && change.defaultPersonaName !== null)
  )
}
