export namespace BuiltInAgents {
  export type Entry = {
    readonly name: string
    readonly label: string
    readonly role: string
    readonly switchable: boolean
    readonly formerSeed: boolean
    readonly hasRow: boolean
  }

  export const ALL: readonly Entry[] = [
    { name: "build", label: "Build", role: "Primary coding agent", switchable: true, formerSeed: false, hasRow: true },
    { name: "plan", label: "Plan", role: "Primary, read-only planning", switchable: true, formerSeed: false, hasRow: true },
    { name: "spec", label: "Spec", role: "Read-only specification mode", switchable: true, formerSeed: false, hasRow: false },
    { name: "harness", label: "Harness", role: "Planner, builder and evaluator mode", switchable: true, formerSeed: false, hasRow: false },
    { name: "general", label: "General-purpose", role: "Worker sub-agent", switchable: true, formerSeed: false, hasRow: true },
    { name: "explore", label: "Explore", role: "Read-only search sub-agent", switchable: true, formerSeed: false, hasRow: true },
    { name: "orchestrator", label: "Orchestrator", role: "Coordinates sub-agents", switchable: true, formerSeed: true, hasRow: false },
    { name: "security-review", label: "Security review", role: "Read-only security reviewer", switchable: true, formerSeed: true, hasRow: false },
    { name: "code-review", label: "Code review", role: "Read-only code reviewer", switchable: true, formerSeed: true, hasRow: false },
    { name: "test-writer", label: "Test writer", role: "Writes and runs tests", switchable: true, formerSeed: true, hasRow: false },
    { name: "documentation", label: "Documentation", role: "Writes and updates docs", switchable: true, formerSeed: true, hasRow: false },
  ]

  export const NAMES: readonly string[] = ALL.map((entry) => entry.name)

  export function find(name: string): Entry | undefined {
    return ALL.find((entry) => entry.name === name)
  }

  export function isBuiltIn(name: string): boolean {
    return NAMES.includes(name)
  }

  export function hasRow(name: string): boolean {
    return find(name)?.hasRow === true
  }
}
