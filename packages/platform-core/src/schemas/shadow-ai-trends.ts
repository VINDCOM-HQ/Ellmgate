import z from "zod"

export namespace ShadowAiTrends {
  export const WEEKS = 12
  export const REMEDIATION_WINDOW_DAYS = 90

  const Count = z.number().int().min(0)
  const Days = z.number().min(0).nullable()

  export const Week = z.strictObject({
    weekStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    newComponents: Count,
    stillNeedingAction: Count,
  })
  export type Week = z.infer<typeof Week>

  export const Remediation = z.strictObject({
    windowDays: z.number().int().min(1),
    remediated: Count,
    medianDays: Days,
    p90Days: Days,
  })
  export type Remediation = z.infer<typeof Remediation>

  export const Coverage = z.strictObject({
    platform: z.string().max(16),
    devices: Count,
    findings: Count,
    enforced: Count,
    partial: Count,
    notEnforceable: Count,
    needsAction: Count,
  })
  export type Coverage = z.infer<typeof Coverage>

  export const Trends = z.strictObject({
    generatedAt: z.string().datetime(),
    weeks: z.array(Week).max(WEEKS),
    remediation: Remediation,
    coverage: z.array(Coverage).max(8),
  })
  export type Trends = z.infer<typeof Trends>
}
