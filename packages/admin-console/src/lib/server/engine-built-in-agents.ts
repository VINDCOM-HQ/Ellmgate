import { BuiltInPersonaSeeds } from "./built-in-persona-seeds"

export namespace EngineBuiltInAgents {
  export const FORMER_SEEDS: readonly string[] = [
    "orchestrator",
    "security-review",
    "code-review",
    "documentation",
    "test-writer",
  ]

  export const WITHOUT_ROWS: readonly string[] = ["spec", "harness", ...FORMER_SEEDS]

  export const NAMES: readonly string[] = [...BuiltInPersonaSeeds.NAMES, ...WITHOUT_ROWS]

  export function isEngineBuiltIn(name: string): boolean {
    return NAMES.includes(name)
  }

  export function isReservedName(name: string): boolean {
    return WITHOUT_ROWS.includes(name)
  }

  export function keptAsCustom(
    existing: { readonly formerBuiltIn: boolean },
    nextName: string | undefined,
  ): { readonly formerBuiltIn: false } | Record<string, never> {
    return existing.formerBuiltIn && nextName !== undefined && !isEngineBuiltIn(nextName) ? { formerBuiltIn: false } : {}
  }
}
