import { z } from "zod"

export const QUOTA_EXCEEDED_CODE = "quota_exceeded"

const OptionalText = z
  .string()
  .max(200)
  .nullish()
  .transform((value) => (value && value.trim().length > 0 ? value.trim() : null))

export const QuotaLimit = z.object({
  name: OptionalText,
  kind: z.enum(["tokens", "cost"]).catch("tokens"),
  blockedUntil: OptionalText,
})
export type QuotaLimit = z.infer<typeof QuotaLimit>

const UNKNOWN_LIMIT: QuotaLimit = { name: null, kind: "tokens", blockedUntil: null }

const LimitCarrier = z.object({ limit: z.unknown() })
const HouseEnvelope = z.object({ error: z.object({ details: LimitCarrier }) })
const FrameEnvelope = z.object({ error: LimitCarrier })

export function isQuotaExceededCode(code: unknown): boolean {
  return code === QUOTA_EXCEEDED_CODE
}

const NestedCode = z.object({ error: z.object({ code: z.string() }) })

export function isQuotaExceededFrame(parsed: unknown): boolean {
  const flat = z.object({ code: z.string() }).safeParse(parsed)
  if (flat.success && isQuotaExceededCode(flat.data.code)) return true
  const nested = NestedCode.safeParse(parsed)
  return nested.success && isQuotaExceededCode(nested.data.error.code)
}

export function quotaLimitFrom(body: unknown): QuotaLimit {
  const house = HouseEnvelope.safeParse(body)
  const frame = FrameEnvelope.safeParse(body)
  const carrier = house.success
    ? house.data.error.details
    : frame.success
      ? frame.data.error
      : LimitCarrier.safeParse(body).data
  const parsed = QuotaLimit.safeParse(carrier?.limit)
  return parsed.success ? parsed.data : UNKNOWN_LIMIT
}

export function formatQuotaReset(blockedUntil: string): string {
  const instant = new Date(blockedUntil)
  if (Number.isNaN(instant.getTime())) return blockedUntil
  return `${instant.toISOString().slice(0, 16).replace("T", " ")} UTC`
}

export function quotaExceededMessage(limit: QuotaLimit): string {
  const noun = limit.kind === "cost" ? "cost" : "token"
  const subject = limit.name ? `the "${limit.name}" ${noun} limit` : `your ${noun} limit`
  const reset = limit.blockedUntil
    ? `It resets at ${formatQuotaReset(limit.blockedUntil)}.`
    : "Contact your administrator to raise it."
  return `Usage limit reached: ${subject} has been exceeded. ${reset}`
}

export class QuotaExceededError extends Error {
  constructor(readonly limit: QuotaLimit) {
    super(quotaExceededMessage(limit))
    this.name = "QuotaExceededError"
  }
}
