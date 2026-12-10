import z from "zod"

export namespace SessionDeleteAudit {
  export const DELETE_ACTION = "gateway.session.delete"
  export const SCOPES = ["one", "all"] as const

  export const Scope = z.enum(SCOPES)
  export type Scope = z.infer<typeof Scope>

  export const Event = z
    .strictObject({
      requestId: z.string().uuid(),
      action: z.literal(DELETE_ACTION),
      userId: z.string().uuid(),
      sessionsDeleted: z.number().int().nonnegative(),
      sharedCopiesRemoved: z.number().int().nonnegative(),
      scope: Scope,
    })
    .meta({ ref: "SessionDeleteAuditEvent" })
  export type Event = z.infer<typeof Event>
}
