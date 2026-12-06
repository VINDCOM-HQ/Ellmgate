import z from "zod"

export namespace ObservabilityRetention {
  export const LIMITS = {
    minDays: 1,
    maxDays: 3650,
    auditTrailMinDays: 365,
  } as const

  export const DEFAULTS = {
    applicationLogDays: 30,
    traceSpanDays: 30,
    auditTrailDays: 365,
  } as const

  const days = z.number().int().min(LIMITS.minDays).max(LIMITS.maxDays)

  export const Policy = z
    .object({
      applicationLogDays: days,
      traceSpanDays: days,
      auditTrailDays: z.number().int().min(LIMITS.auditTrailMinDays).max(LIMITS.maxDays),
    })
    .strict()

  export type Policy = z.infer<typeof Policy>
}
