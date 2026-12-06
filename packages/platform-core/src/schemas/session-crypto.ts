import z from "zod"

export namespace SessionCrypto {
  export const Action = z.enum(["scan", "purge", "reseal_title"])
  export type Action = z.infer<typeof Action>

  export const InitiatedBy = z.enum(["user", "admin_operator"])
  export type InitiatedBy = z.infer<typeof InitiatedBy>

  export const AuditEvent = z
    .strictObject({
      subjectUserId: z.string().uuid(),
      actorUserId: z.string().uuid(),
      requestId: z.string().uuid(),
      action: Action,
      initiatedBy: InitiatedBy,
      operatorEmail: z.string().max(320).optional(),
      ipAddress: z.string().max(45).optional(),
      userAgent: z.string().max(512).optional(),
      reason: z.string().max(500).optional(),
      sessionsScanned: z.number().int().nonnegative(),
      sessionsAffected: z.number().int().nonnegative(),
      sessionsPurged: z.number().int().nonnegative(),
      messagesUnavailable: z.number().int().nonnegative(),
      foldersScanned: z.number().int().nonnegative(),
      foldersAffected: z.number().int().nonnegative(),
      attachmentsUnavailable: z.number().int().nonnegative(),
      sessionIdsSample: z.array(z.string().uuid()),
      sessionIdsTruncated: z.boolean(),
    })
    .meta({ ref: "SessionCryptoAuditEvent" })

  export type AuditEvent = z.infer<typeof AuditEvent>
}
