import type { z } from "zod"
import type { zAgentSession, zHarnessLesson, zSessionUsage, zSubAgentRun, zTriggerResult } from "@ellmgate-ai/sdk/engine-zod"

export type SubAgentRun = z.infer<typeof zSubAgentRun>
export type SessionUsage = z.infer<typeof zSessionUsage>
export type HarnessLesson = z.infer<typeof zHarnessLesson>
export type AgentSession = z.infer<typeof zAgentSession>
export type TriggerResult = z.infer<typeof zTriggerResult>
