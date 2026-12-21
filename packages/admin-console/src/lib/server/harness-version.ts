import { AgentHarness } from "@vindcom/platform-core/schemas/agent-harness"

export namespace HarnessVersion {
  type Definition = AgentHarness.Definition

  function sorted(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(sorted)
    if (value === null || typeof value !== "object") return value
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, entry]) => entry !== undefined)
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([key, entry]) => [key, sorted(entry)]),
    )
  }

  function content(definition: Definition): string {
    return JSON.stringify(sorted(Object.fromEntries(Object.entries(definition).filter(([key]) => key !== "version"))))
  }

  function parsedStored(stored: unknown): Definition | null {
    const parsed = AgentHarness.Definition.safeParse(stored)
    return parsed.success ? parsed.data : null
  }

  export function settle<T extends Definition | null | undefined>(stored: unknown, incoming: T): T {
    if (incoming === null || incoming === undefined) return incoming
    const previous = parsedStored(stored)
    if (!previous) return { ...incoming, version: 1 }
    const version = content(previous) === content(incoming) ? previous.version : previous.version + 1
    return { ...incoming, version }
  }
}
