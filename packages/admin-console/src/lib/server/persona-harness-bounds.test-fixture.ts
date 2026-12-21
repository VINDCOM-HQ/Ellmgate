import { AgentHarness } from "@vindcom/platform-core/schemas/agent-harness"
import { ImprovementTargeting } from "@vindcom/platform-core/schemas/improvement-targeting"
import { randomUUID } from "node:crypto"

export namespace PersonaHarnessBounds {
  export const HARNESS_MAX_BYTES = 4_194_304
  export const IMPROVEMENT_POLICY_MAX_BYTES = 131_072

  const WIDE = "€"

  function wide(length: number): string {
    return WIDE.repeat(length)
  }

  function asciiName(index: number, length: number): string {
    return `n${index}-`.padEnd(length, "x")
  }

  function largestScripts(): AgentHarness.CheckScript[] {
    const content = wide(65_536)
    const digest = AgentHarness.contentDigest(content)
    return Array.from({ length: 16 }, (_, index) => ({
      name: asciiName(index, 64),
      interpreter: "bash" as const,
      digest,
      content,
    }))
  }

  function largestTriggers(): AgentHarness.Trigger[] {
    return Array.from({ length: 16 }, () => ({
      event: "before_finish" as const,
      action: { kind: "delegate_check" as const, persona: asciiName(0, 128), prompt: wide(2000) },
    }))
  }

  export function largestHarness(): AgentHarness.Definition {
    return AgentHarness.Definition.parse({
      version: 1,
      workingRules: wide(4000),
      toolSet: Array.from({ length: 128 }, (_, index) => asciiName(index, 128)),
      toolGuidance: Object.fromEntries(Array.from({ length: 64 }, (_, index) => [asciiName(index, 128), wide(1000)])),
      delegation: { targets: Array.from({ length: 32 }, () => wide(128)), maxDepth: 2, maxParallel: 16 },
      skills: Array.from({ length: 32 }, () => wide(128)),
      checkScripts: largestScripts(),
      triggers: largestTriggers(),
      limits: { maxSteps: 200, wallTimeMinutes: 1440, maxRetries: 10 },
      improvement: { mode: "automatic", candidates: 4, spendCeilingUsd: 1000 },
      lessons: { enabled: true, maxKept: 50 },
    })
  }

  function ids(): string[] {
    return Array.from({ length: AgentHarness.AUDIENCE_IDS_MAX }, () => randomUUID())
  }

  export function largestImprovementPolicy(): ImprovementTargeting.Stored {
    return ImprovementTargeting.Stored.parse({
      policy: { agents: Array.from({ length: 64 }, (_, index) => asciiName(index, 128)), lessons: true },
      audience: { userIds: ids(), roleIds: ids(), departmentIds: ids() },
    })
  }

  export function oversized(bytes: number): Record<string, string> {
    return { padding: "a".repeat(bytes) }
  }
}
