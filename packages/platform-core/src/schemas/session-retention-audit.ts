import z from "zod"
import { HouseTimestamp } from "./house-timestamp"

export namespace SessionRetentionAudit {
  export const PURGE_ACTION = "gateway.session_retention.purge"
  export const SYSTEM_INITIATOR = "system"
  export const MAX_USERS = 1000
  export const RETENTION_DAYS_MAX = 3650

  export const UserCount = z.strictObject({
    userId: z.string().uuid(),
    sessionsPurged: z.number().int().nonnegative(),
  })
  export type UserCount = z.infer<typeof UserCount>

  export const Event = z
    .strictObject({
      requestId: z.string().uuid(),
      action: z.literal(PURGE_ACTION),
      initiatedBy: z.literal(SYSTEM_INITIATOR),
      cutoff: HouseTimestamp.Schema,
      retentionDays: z.number().int().min(1).max(RETENTION_DAYS_MAX),
      sessionsPurged: z.number().int().nonnegative(),
      users: z.array(UserCount).max(MAX_USERS),
      usersTruncated: z.boolean(),
    })
    .meta({ ref: "SessionRetentionAuditEvent" })
  export type Event = z.infer<typeof Event>
}
