import type { ManagedConfigV2 } from "@vindcom/platform-core/config/managed-config-v2"
import type { ManagedConfigHarness } from "@vindcom/platform-core/config/managed-config-v2-harness"
import { ImprovementTargeting } from "@vindcom/platform-core/schemas/improvement-targeting"
import { EngineBuiltInAgents } from "#lib/server/engine-built-in-agents.ts"
import { persona, switchedOffBuiltIns, uniqueBy, type PersonaRow } from "./managed-config-mapping"
import { PersonaAvailability } from "./persona-availability"

export type DeliveryInput = {
  readonly rows: readonly (PersonaRow & { readonly enabled: boolean })[]
  readonly availability: readonly PersonaAvailability.Row[]
  readonly tenantDisabled: readonly string[]
  readonly consoleAssistantPersonaName: string | null
  readonly improvement: unknown
  readonly caller: PersonaAvailability.Caller
}

export type Delivered = {
  readonly personas: ManagedConfigV2.Persona[]
  readonly disabled: string[]
  readonly agentAvailability: ManagedConfigHarness.AgentAvailability | undefined
  readonly improvementPolicy: ManagedConfigHarness.ImprovementPolicy | undefined
}

function builtInAvailability(
  allowed: PersonaAvailability.Allowed,
): ManagedConfigHarness.AgentAvailability | undefined {
  const entries = EngineBuiltInAgents.NAMES.filter(allowed.targeted).flatMap(
    (name): [string, ManagedConfigV2.ClientApp[]][] => {
      if (!allowed.allows(name)) return [[name, []]]
      const apps = allowed.apps(name)
      return apps === undefined ? [] : [[name, apps]]
    },
  )
  return entries.length === 0 ? undefined : Object.fromEntries(entries)
}

function improvementFor(
  stored: unknown,
  caller: PersonaAvailability.Caller,
  receives: (name: string) => boolean,
): ManagedConfigHarness.ImprovementPolicy | undefined {
  const parsed = ImprovementTargeting.Stored.safeParse(stored)
  if (!parsed.success || !PersonaAvailability.audienceAllows(parsed.data.audience, caller)) return undefined
  const { agents, lessons } = parsed.data.policy
  if (agents === "all") return { agents, lessons }
  const named = agents.filter(receives)
  return named.length === 0 ? undefined : { agents: named, lessons }
}

export function deliverPersonas(input: DeliveryInput): Delivered {
  const allowed = PersonaAvailability.allowedFor(input.availability, input.caller)
  const refusedBuiltIns = EngineBuiltInAgents.NAMES.filter((name) => !allowed.allows(name))
  const disabled = switchedOffBuiltIns([...input.tenantDisabled, ...refusedBuiltIns], input.rows)
  const personas = uniqueBy(
    input.rows
      .filter((row) => row.enabled && row.name !== input.consoleAssistantPersonaName && allowed.allows(row.name))
      .flatMap((row) => {
        const mapped = persona(row, allowed.apps(row.name))
        return mapped ? [mapped] : []
      }),
    (entry) => entry.name,
  )
  const delivered = new Set(personas.map((entry) => entry.name))
  const receives = (name: string): boolean =>
    delivered.has(name) || (EngineBuiltInAgents.isEngineBuiltIn(name) && allowed.allows(name))
  return {
    personas,
    disabled,
    agentAvailability: builtInAvailability(allowed),
    improvementPolicy: improvementFor(input.improvement, input.caller, receives),
  }
}
