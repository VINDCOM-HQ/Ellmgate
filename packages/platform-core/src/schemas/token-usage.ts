import z from "zod"
import { HouseTimestamp } from "./house-timestamp"

export namespace TokenUsage {
  export const Event = z
    .object({
      sessionId: z.string(),
      model: z.string(),
      provider: z.string(),
      inputTokens: z.number().int().min(0),
      outputTokens: z.number().int().min(0),
      reasoningTokens: z.number().int().min(0).default(0),
      cacheReadTokens: z.number().int().min(0).default(0),
      cacheWriteTokens: z.number().int().min(0).default(0),
      costMicroCents: z.number().int().min(0).default(0),
      occurredAt: HouseTimestamp.Schema,
      traceId: z.string().max(255).optional(),
      latencyMs: z.number().int().nonnegative().max(3_600_000).optional(),
    })
    .meta({ ref: "TokenUsageEvent" })

  export type Event = z.infer<typeof Event>

  export const DailySummary = z
    .object({
      date: z.string(),
      model: z.string(),
      provider: z.string(),
      inputTokens: z.number(),
      outputTokens: z.number(),
      reasoningTokens: z.number(),
      cacheReadTokens: z.number(),
      cacheWriteTokens: z.number(),
      costMicroCents: z.number(),
      requestCount: z.number(),
    })
    .meta({ ref: "TokenUsageDailySummary" })

  export type DailySummary = z.infer<typeof DailySummary>
}
