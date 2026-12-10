import z from "zod"

export namespace SessionDownloadAudit {
  export const DOWNLOAD_ACTION = "gateway.session.download"
  export const FORMATS = ["markdown"] as const

  export const Format = z.enum(FORMATS)
  export type Format = z.infer<typeof Format>

  export const Event = z
    .strictObject({
      requestId: z.string().uuid(),
      action: z.literal(DOWNLOAD_ACTION),
      userId: z.string().uuid(),
      sessionId: z.string().uuid(),
      messages: z.number().int().nonnegative(),
      format: Format,
    })
    .meta({ ref: "SessionDownloadAuditEvent" })
  export type Event = z.infer<typeof Event>
}
