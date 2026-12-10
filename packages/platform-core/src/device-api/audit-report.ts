import z from "zod"
import { AGENT_AUDIT_AGENT_TYPES } from "@vindcom/platform-core/enterprise-contracts/audit-upstream-batch"

export namespace AuditReport {
  export const PATH = "/api/v1/device/audit-reports"
  export const MAX_BODY_BYTES = 4096
  export const MAX_RECORDS = 100_000
  export const SIGNED_TEXT_DOMAIN = "ellmgate-audit-report:v1"

  const Sequence = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
  const Hash = z.string().regex(/^[0-9a-f]{64}$/)
  const Key = z.string().regex(/^[A-Za-z0-9_-]{43}$/)
  const Signature = z.string().regex(/^[A-Za-z0-9_-]{86}$/)
  const SIGNED_DEVICE_ID = /^[0-9a-f]{64}$/

  export const AgentType = z.enum(AGENT_AUDIT_AGENT_TYPES)
  export type AgentType = z.infer<typeof AgentType>

  export const Body = z
    .strictObject({
      deviceId: z.string().min(1).max(128),
      agentType: AgentType,
      firstSequence: Sequence.nullable(),
      lastSequence: Sequence.nullable(),
      records: z.number().int().min(0).max(MAX_RECORDS),
      integrityAlerts: z.number().int().nonnegative().max(MAX_RECORDS),
      prev: Hash.nullable(),
      head: Hash.nullable(),
      key: Key.nullable(),
      signature: Signature.optional(),
    })
    .superRefine((body, context) => {
      if (body.integrityAlerts > body.records) {
        context.addIssue({
          code: "custom",
          path: ["integrityAlerts"],
          message: "integrityAlerts cannot exceed records",
        })
      }
      if (body.records === 0) return
      const { firstSequence, lastSequence } = body
      if (firstSequence === null || lastSequence === null || body.head === null) {
        context.addIssue({
          code: "custom",
          path: ["records"],
          message: "A report of records needs firstSequence, lastSequence and head",
        })
        return
      }
      if (lastSequence < firstSequence || lastSequence - firstSequence + 1 !== body.records) {
        context.addIssue({
          code: "custom",
          path: ["records"],
          message: "records must equal lastSequence - firstSequence + 1",
        })
      }
    })

  export type Body = z.infer<typeof Body>

  export function signedText(body: Body): string | null {
    const { deviceId, firstSequence, lastSequence, prev, head, key } = body
    if (body.records === 0 || !SIGNED_DEVICE_ID.test(deviceId)) return null
    if (firstSequence === null || lastSequence === null || prev === null || head === null || key === null) return null
    return [
      SIGNED_TEXT_DOMAIN,
      deviceId,
      body.agentType,
      firstSequence,
      lastSequence,
      body.records,
      body.integrityAlerts,
      prev,
      head,
      key,
    ].join("\n")
  }

  export const Reply = z.strictObject({ recorded: z.boolean() })
  export type Reply = z.infer<typeof Reply>

  export const ReplyBody = z.strictObject({ data: Reply })
  export type ReplyBody = z.infer<typeof ReplyBody>
}
