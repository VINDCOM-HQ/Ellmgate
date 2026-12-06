import z from "zod"

export namespace DeviceAuditBatch {
  export const PATH = "/api/v1/device/audit-events"
  export const MAX_BATCH_SIZE = 200
  export const MAX_BATCH_BYTES = 1_048_576

  const Count = z.number().int().min(0).max(MAX_BATCH_SIZE)

  export const Accepted = z.strictObject({ accepted: Count, duplicate: Count })
  export type Accepted = z.infer<typeof Accepted>

  export const AcceptedBody = z.strictObject({ data: Accepted })
  export type AcceptedBody = z.infer<typeof AcceptedBody>
}
