import z from "zod"
import { HouseTimestamp } from "./house-timestamp"

export namespace GatewayAuditDropped {
  export const ACTION = "gateway.audit.dropped"
  export const RESOURCE = "gateway_audit_outbox"
  export const KINDS = ["chat_outcome", "tool_approval", "session_delete", "session_retention"] as const
  export const REASONS = ["outbox_full", "undeliverable"] as const
  export const MAX_DROPPED = 9_007_199_254_740_991

  export const Kind = z.enum(KINDS)
  export type Kind = z.infer<typeof Kind>

  export const Reason = z.enum(REASONS)
  export type Reason = z.infer<typeof Reason>

  const droppedCount = z.number().int().min(1).max(MAX_DROPPED)

  export const Entry = z.strictObject({
    kind: Kind,
    reason: Reason,
    dropped: droppedCount,
    firstDroppedAt: HouseTimestamp.Schema,
    lastDroppedAt: HouseTimestamp.Schema,
  })
  export type Entry = z.infer<typeof Entry>

  function inOrder(first: string, last: string): boolean {
    return HouseTimestamp.millis(first) <= HouseTimestamp.millis(last)
  }

  export const Event = z
    .strictObject({
      requestId: z.string().uuid(),
      action: z.literal(ACTION),
      dropped: droppedCount,
      firstDroppedAt: HouseTimestamp.Schema,
      lastDroppedAt: HouseTimestamp.Schema,
      entries: z
        .array(Entry)
        .min(1)
        .max(KINDS.length * REASONS.length),
    })
    .superRefine((event, context) => {
      const pairs = event.entries.map((entry) => `${entry.kind}:${entry.reason}`)
      if (new Set(pairs).size !== pairs.length) {
        context.addIssue({ code: "custom", path: ["entries"], message: "Each kind and reason may appear once" })
      }
      const total = event.entries.reduce((sum, entry) => sum + entry.dropped, 0)
      if (total !== event.dropped) {
        context.addIssue({ code: "custom", path: ["dropped"], message: "The total must equal the sum of the entries" })
      }
      if (!inOrder(event.firstDroppedAt, event.lastDroppedAt)) {
        context.addIssue({ code: "custom", path: ["lastDroppedAt"], message: "The last drop precedes the first" })
      }
      event.entries.forEach((entry, index) => {
        const outside =
          !inOrder(entry.firstDroppedAt, entry.lastDroppedAt) ||
          !inOrder(event.firstDroppedAt, entry.firstDroppedAt) ||
          !inOrder(entry.lastDroppedAt, event.lastDroppedAt)
        if (outside) {
          context.addIssue({
            code: "custom",
            path: ["entries", index, "lastDroppedAt"],
            message: "An entry's drops must fall within the summary window",
          })
        }
      })
    })
    .meta({ ref: "GatewayAuditDroppedEvent" })
  export type Event = z.infer<typeof Event>
}
