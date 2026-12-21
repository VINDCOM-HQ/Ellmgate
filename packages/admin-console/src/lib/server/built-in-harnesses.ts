import { z } from "zod"
import { AgentHarness } from "@vindcom/platform-core/schemas/agent-harness"
import { BuiltInHarnessFiles } from "@vindcom/platform-core/agents/built-in-harness-files"
import type { BuiltInHarnessView } from "#lib/built-in-harness-view.ts"

const Shipped = z.object({
  name: AgentHarness.AgentName,
  mode: z.enum(["primary", "subagent", "all"]),
  description: z.string().max(1024),
  harness: AgentHarness.Definition,
})

const SHIPPED: readonly unknown[] = BuiltInHarnessFiles.ALL

export namespace BuiltInHarnesses {
  export function all(): readonly BuiltInHarnessView.Summary[] {
    return SHIPPED.flatMap((entry) => {
      const parsed = Shipped.safeParse(entry)
      return parsed.success ? [parsed.data] : []
    })
  }

  export function find(name: string): BuiltInHarnessView.Summary | undefined {
    return all().find((entry) => entry.name === name)
  }

  export function knownTools(): readonly string[] {
    const names = all().flatMap((entry) => [
      ...(entry.harness.toolSet ?? []),
      ...Object.keys(entry.harness.toolGuidance ?? {}),
    ])
    return [...new Set(names)].sort()
  }
}
