import z from "zod"
import { AgentHarness } from "../schemas/agent-harness"

export namespace ManagedConfigHarness {
  export const Definition = AgentHarness.Definition

  export const ClientApps = z.array(AgentHarness.ClientApp)

  export const AgentAvailability = z.record(AgentHarness.AgentName, ClientApps)
  export type AgentAvailability = z.infer<typeof AgentAvailability>

  export const SubagentPolicy = z.strictObject({
    maxDepth: z.number().int().min(0).max(2).optional(),
    maxRunning: z.number().int().min(1).max(16).optional(),
    maxQueued: z.number().int().min(0).max(16).optional(),
    maxHeavyShell: z.number().int().min(1).max(16).optional(),
    resourceBufferPercent: z.number().int().min(0).max(90).optional(),
  })
  export type SubagentPolicy = z.infer<typeof SubagentPolicy>

  export const IMPROVEMENT_AGENTS_MAX = 64

  export const ImprovementPolicy = z.strictObject({
    agents: z.union([z.literal("all"), z.array(AgentHarness.AgentName).max(IMPROVEMENT_AGENTS_MAX)]),
    lessons: z.boolean(),
  })
  export type ImprovementPolicy = z.infer<typeof ImprovementPolicy>
}
