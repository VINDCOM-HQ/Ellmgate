import z from "zod"
import { AGENT_AUDIT_AGENT_TYPES } from "@vindcom/platform-core/enterprise-contracts/audit-upstream-batch"
import { DeviceAuditBatch } from "@vindcom/platform-core/device-api/audit-batch"
import { AuditEvent } from "./event-schema"
import type { EventCategory } from "./event-ids"

export namespace AgentAuditBatch {
  export const MAX_BATCH_SIZE = DeviceAuditBatch.MAX_BATCH_SIZE

  export const Entry = z
    .strictObject({
      sequence: z.number().int().nonnegative(),
      event: AuditEvent.Event,
    })
    .meta({ ref: "AgentAuditEntry" })

  export type Entry = z.infer<typeof Entry>

  export const AgentType = z.enum(AGENT_AUDIT_AGENT_TYPES)

  export type AgentType = z.infer<typeof AgentType>

  export const Batch = z
    .strictObject({
      deviceId: z.string().min(1).max(128),
      agentType: AgentType,
      events: z.array(Entry).min(1).max(MAX_BATCH_SIZE),
    })
    .meta({ ref: "AgentAuditBatch" })

  export type Batch = z.infer<typeof Batch>

  export function firstMismatchedEventId(batch: Batch): number {
    return batch.events.findIndex(
      (entry) =>
        entry.event.eventId !== AuditEvent.resolveEventId(entry.event.category as EventCategory, entry.event.action),
    )
  }
}
