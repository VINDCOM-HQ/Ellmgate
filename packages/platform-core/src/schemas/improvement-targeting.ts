import z from "zod"
import { AgentHarness } from "./agent-harness"
import { ManagedConfigHarness } from "../config/managed-config-v2-harness"

export namespace ImprovementTargeting {
  export const Stored = z.strictObject({
    policy: ManagedConfigHarness.ImprovementPolicy,
    audience: AgentHarness.Audience.optional(),
  })
  export type Stored = z.infer<typeof Stored>
}
