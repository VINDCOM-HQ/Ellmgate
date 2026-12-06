import z from "zod"
import { HouseTimestamp } from "./house-timestamp"

export namespace UsageProvisionalAudit {
  export const DEAD_LETTER_ACTION = "gateway.usage_provisional.dead_lettered"
  export const SYSTEM_INITIATOR = "system"
  export const ATTEMPTS_MAX = 1_000_000

  export const EntryState = z.enum(["open", "finalized"])
  export type EntryState = z.infer<typeof EntryState>

  export const Event = z
    .strictObject({
      entryId: z.string().uuid(),
      userId: z.string().uuid(),
      action: z.literal(DEAD_LETTER_ACTION),
      initiatedBy: z.literal(SYSTEM_INITIATOR),
      attempts: z.number().int().min(0).max(ATTEMPTS_MAX),
      entryState: EntryState,
      createdAt: HouseTimestamp.Schema,
    })
    .meta({ ref: "UsageProvisionalAuditEvent" })
  export type Event = z.infer<typeof Event>
}
