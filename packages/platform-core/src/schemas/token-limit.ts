import z from "zod"
import { HouseTimestamp } from "./house-timestamp"

export namespace TokenLimit {
  export const Period = z.enum(["daily", "monthly"])
  export type Period = z.infer<typeof Period>

  export const LimitTarget = z.enum(["global", "role", "department"])
  export type LimitTarget = z.infer<typeof LimitTarget>

  export const LimitType = z.enum(["tokens", "cost", "both"])
  export type LimitType = z.infer<typeof LimitType>

  export const Info = z
    .object({
      id: z.string().uuid(),
      tenantId: z.string().uuid(),
      name: z.string().min(1).max(255),
      target: LimitTarget,
      roleId: z.string().uuid().optional(),
      departmentId: z.string().uuid().optional(),
      period: Period,
      limitType: LimitType,
      maxTokens: z.number().int().positive().optional(),
      maxCostMicroCents: z.number().int().positive().optional(),
      startsAt: HouseTimestamp.Schema,
      endsAt: HouseTimestamp.Schema.optional(),
      enabled: z.boolean().default(true),
      createdAt: HouseTimestamp.Schema,
      updatedAt: HouseTimestamp.Schema,
    })
    .meta({ ref: "TokenLimit" })

  export type Info = z.infer<typeof Info>

  export const Create = Info.omit({
    id: true,
    tenantId: true,
    createdAt: true,
    updatedAt: true,
  }).meta({ ref: "TokenLimitCreate" })

  export type Create = z.infer<typeof Create>

  export const Update = Create.partial().meta({ ref: "TokenLimitUpdate" })
  export type Update = z.infer<typeof Update>

  export const Managed = z
    .object({
      name: z.string().min(1).max(255).optional(),
      limitType: LimitType,
      period: Period,
      maxTokens: z.number().int().positive().optional(),
      maxCostMicroCents: z.number().int().positive().optional(),
      currentTokens: z.number().int().min(0),
      currentCostMicroCents: z.number().int().min(0),
      periodStartsAt: HouseTimestamp.Schema,
      periodEndsAt: HouseTimestamp.Schema.optional(),
    })
    .meta({ ref: "TokenLimitManaged" })

  export type Managed = z.infer<typeof Managed>

  export function toManaged(
    limit: Info,
    currentTokens: number,
    currentCostMicroCents: number,
    periodStart: string,
    periodEnd?: string,
  ): Managed {
    return {
      name: limit.name,
      limitType: limit.limitType,
      period: limit.period,
      maxTokens: limit.maxTokens,
      maxCostMicroCents: limit.maxCostMicroCents,
      currentTokens,
      currentCostMicroCents,
      periodStartsAt: periodStart,
      periodEndsAt: periodEnd,
    }
  }

  export const ExceededKind = z.enum(["tokens", "cost"])
  export type ExceededKind = z.infer<typeof ExceededKind>

  export function countedTokens(usage: {
    inputTokens: number
    outputTokens: number
    cacheWriteTokens?: number
  }): number {
    return Math.max(0, usage.inputTokens) + Math.max(0, usage.outputTokens) + Math.max(0, usage.cacheWriteTokens ?? 0)
  }

  export function periodBounds(period: Period, now: Date): { periodStart: string; periodEnd: string } {
    if (period === "daily") {
      const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
      const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1))
      return { periodStart: start.toISOString(), periodEnd: end.toISOString() }
    }
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
    const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1))
    return { periodStart: start.toISOString(), periodEnd: end.toISOString() }
  }

  export function isActiveAt(
    limit: { enabled: boolean; startsAt: Date | string; endsAt?: Date | string | null },
    now: Date,
  ): boolean {
    if (!limit.enabled) return false
    if (new Date(limit.startsAt).getTime() > now.getTime()) return false
    if (limit.endsAt && new Date(limit.endsAt).getTime() <= now.getTime()) return false
    return true
  }

  export function exceededKind(managed: Managed): ExceededKind | null {
    const tokensApply = managed.limitType === "tokens" || managed.limitType === "both"
    const costApply = managed.limitType === "cost" || managed.limitType === "both"
    if (tokensApply && managed.maxTokens !== undefined && managed.currentTokens >= managed.maxTokens) return "tokens"
    if (
      costApply &&
      managed.maxCostMicroCents !== undefined &&
      managed.currentCostMicroCents >= managed.maxCostMicroCents
    )
      return "cost"
    return null
  }

  export function isExceeded(managed: Managed): boolean {
    return exceededKind(managed) !== null
  }
}
