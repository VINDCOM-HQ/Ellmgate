import type { AgentHarness } from "@vindcom/platform-core/schemas/agent-harness"

export namespace BuiltInHarnessView {
  export type Summary = {
    readonly name: string
    readonly mode: "primary" | "subagent" | "all"
    readonly description: string
    readonly harness: AgentHarness.Definition
  }

  export type Fact = { readonly label: string; readonly value: string }

  const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`

  function delegationFact(delegation: AgentHarness.Delegation | undefined): string {
    if (!delegation) return "Not set; the engine ceilings apply"
    const targets = delegation.targets === undefined ? "any agent" : delegation.targets.join(", ") || "no agent"
    const mode = delegation.mode === "read_only" ? "read-only" : "may write"
    const depth =
      delegation.maxDepth === undefined ? "" : `, ${plural(delegation.maxDepth, "level", "levels")} below it`
    const parallel = delegation.maxParallel === undefined ? "" : `, ${delegation.maxParallel} of its own at once`
    return `${targets} (${mode}${depth}${parallel})`
  }

  function limitsFact(limits: AgentHarness.Limits | undefined): string {
    const parts = [
      limits?.maxSteps === undefined ? null : plural(limits.maxSteps, "step", "steps"),
      limits?.wallTimeMinutes === undefined ? null : plural(limits.wallTimeMinutes, "minute", "minutes"),
      limits?.maxRetries === undefined ? null : plural(limits.maxRetries, "retry", "retries"),
    ].filter((part): part is string => part !== null)
    return parts.length === 0 ? "Engine ceilings" : parts.join(", ")
  }

  export function facts(harness: AgentHarness.Definition): readonly Fact[] {
    return [
      {
        label: "Tool set",
        value: harness.toolSet === undefined ? "Every tool policy allows" : plural(harness.toolSet.length, "tool", "tools"),
      },
      { label: "Delegation", value: delegationFact(harness.delegation) },
      { label: "Skills", value: harness.skills?.length ? harness.skills.join(", ") : "None" },
      { label: "Loop limits", value: limitsFact(harness.limits) },
      {
        label: "Checks and triggers",
        value: `${plural(harness.checkScripts?.length ?? 0, "check script", "check scripts")}, ${plural(harness.triggers?.length ?? 0, "trigger", "triggers")}`,
      },
    ]
  }
}
