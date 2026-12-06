import z from "zod"
import { HouseTimestamp } from "./house-timestamp"

export namespace McpToolCallCapture {
  export const PAYLOAD_MAX_BYTES = 65_536
  export const CALLS_PER_BATCH = 4
  export const INGEST_MAX_BYTES = 4 * 1_048_576
  export const SURFACES = ["engine", "agentic"] as const
  export const OUTCOMES = ["completed", "timed_out", "failed"] as const
  export const NAME_MAX_LENGTH = 256

  export const Surface = z.enum(SURFACES)
  export type Surface = z.infer<typeof Surface>
  export const Outcome = z.enum(OUTCOMES)
  export type Outcome = z.infer<typeof Outcome>

  const name = z.string().min(1).max(NAME_MAX_LENGTH)
  const payload = z
    .string()
    .max(PAYLOAD_MAX_BYTES)
    .refine((value) => new TextEncoder().encode(value).length <= PAYLOAD_MAX_BYTES, {
      message: `must be at most ${PAYLOAD_MAX_BYTES} bytes`,
    })

  export const Call = z
    .strictObject({
      occurredAt: HouseTimestamp.Schema,
      mcpServerId: z.uuid(),
      toolName: name,
      wireName: name,
      surface: Surface,
      userId: z.uuid(),
      integrationKeyId: z.uuid().optional(),
      requestId: z.uuid().optional(),
      sessionId: z.uuid().optional(),
      outcome: Outcome,
      isError: z.boolean(),
      durationMs: z.number().int().nonnegative().max(86_400_000),
      payloadsWithheld: z.boolean(),
      arguments: payload.optional(),
      result: payload.optional(),
      argumentsTruncated: z.boolean(),
      resultTruncated: z.boolean(),
    })
    .refine((call) => !call.payloadsWithheld || (call.arguments === undefined && call.result === undefined), {
      message: "a call whose payloads were withheld carries no payload",
      path: ["payloadsWithheld"],
    })
  export type Call = z.infer<typeof Call>

  export const Batch = z.strictObject({
    calls: z.array(Call).min(1).max(CALLS_PER_BATCH),
  })
  export type Batch = z.infer<typeof Batch>
}
