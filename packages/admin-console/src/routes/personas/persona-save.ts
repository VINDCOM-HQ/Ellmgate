import type { AgentHarness } from "@vindcom/platform-core/schemas/agent-harness"
import { BuiltInAgents } from "#lib/built-in-agents.ts"

export type HarnessPayloadInput = {
  readonly editing: boolean
  readonly harnessLocked: boolean
  readonly harness: AgentHarness.Definition | null
  readonly availability: AgentHarness.Availability | null
}

export function harnessPayload(input: HarnessPayloadInput): Record<string, unknown> {
  const harness = input.harnessLocked ? {} : input.editing || input.harness ? { harness: input.harness } : {}
  const availability = input.editing || input.availability ? { availability: input.availability } : {}
  return { ...harness, ...availability }
}

export function harnessLockedReason(name: string, editing: boolean): string | null {
  if (!editing || !BuiltInAgents.isBuiltIn(name)) return null
  return `${name} is the name of a built-in agent, so it keeps the harness that ships with the engine. Keep it as a custom persona under a new name to give it its own harness.`
}
