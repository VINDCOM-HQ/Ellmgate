import { ManagedConfigV2 } from "@vindcom/platform-core/config/managed-config-v2"
import { BuiltInAgents } from "#lib/built-in-agents.ts"

export const SWITCHABLE_BUILT_IN_AGENTS: readonly string[] = BuiltInAgents.ALL.filter((agent) => agent.switchable).map(
  (agent) => agent.name,
)

export type DefaultCandidate = { readonly name: string; readonly mode: string; readonly enabled: boolean }

const isPrimaryFacing = (mode: string): boolean => mode === "primary" || mode === "all"

export function isAssignableDefault(
  name: string,
  personas: readonly DefaultCandidate[],
  disabledNativeAgents: readonly string[],
  consoleAssistantPersonaName: string | null,
): boolean {
  if (name === consoleAssistantPersonaName) return false
  const persona = personas.find((entry) => entry.name === name)
  if (persona) return persona.enabled && isPrimaryFacing(persona.mode)
  const builtIn = (ManagedConfigV2.BuiltInPrimaryAgents as readonly string[]).includes(name)
  return builtIn && !disabledNativeAgents.includes(name)
}

export function defaultAgentChoices(
  personas: readonly DefaultCandidate[],
  disabledNativeAgents: readonly string[],
  consoleAssistantPersonaName: string | null,
): string[] {
  const builtIns = ManagedConfigV2.BuiltInPrimaryAgents.filter(
    (name) => !personas.some((persona) => persona.name === name),
  )
  const candidates = [...builtIns, ...personas.map((persona) => persona.name)]
  return [...new Set(candidates)].filter((name) =>
    isAssignableDefault(name, personas, disabledNativeAgents, consoleAssistantPersonaName),
  )
}
