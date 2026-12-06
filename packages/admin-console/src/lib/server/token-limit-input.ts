import { z } from "zod"
import { and, eq } from "drizzle-orm"
import { db } from "#db"
import { roleTable, type tokenLimitTable } from "#schema"
import { ApiError } from "#lib/server/api-utils.ts"
import { getDepartmentById } from "#lib/server/department-utils.ts"
import { HouseTimestamp } from "@vindcom/platform-core/schemas/house-timestamp"
import { issuesValidationError, validationError } from "@vindcom/platform-core/http/api-error"

type TokenLimitRow = typeof tokenLimitTable.$inferSelect

export const MAX_LIMIT_TOKENS = 1_000_000_000_000
export const MAX_LIMIT_COST_MICRO_CENTS = 100_000_000 * 10_000_000

const limitFields = {
  name: z.string().trim().min(1).max(255),
  target: z.enum(["global", "role", "department"]),
  roleId: z.string().uuid().nullable().optional(),
  departmentId: z.string().uuid().nullable().optional(),
  period: z.enum(["daily", "monthly"]),
  limitType: z.enum(["tokens", "cost", "both"]),
  maxTokens: z.number().int().positive().max(MAX_LIMIT_TOKENS).nullable().optional(),
  maxCostMicroCents: z.number().int().positive().max(MAX_LIMIT_COST_MICRO_CENTS).nullable().optional(),
  startsAt: HouseTimestamp.Schema,
  endsAt: HouseTimestamp.Schema.nullable().optional(),
  enabled: z.boolean(),
}

export const CreateTokenLimitBody = z.object({ ...limitFields, enabled: limitFields.enabled.default(true) }).strict()
export const UpdateTokenLimitBody = z.object(limitFields).partial().strict()

export type CreateTokenLimitBody = z.infer<typeof CreateTokenLimitBody>
export type UpdateTokenLimitBody = z.infer<typeof UpdateTokenLimitBody>

export interface NormalisedTokenLimit {
  name: string
  target: "global" | "role" | "department"
  roleId: string | null
  departmentId: string | null
  period: "daily" | "monthly"
  limitType: "tokens" | "cost" | "both"
  maxTokens: number | null
  maxCostMicroCents: number | null
  startsAt: Date
  endsAt: Date | null
  enabled: boolean
}

export const NormalisedTokenLimitSchema = z
  .object({
    name: z.string(),
    target: z.enum(["global", "role", "department"]),
    roleId: z.string().uuid().nullable(),
    departmentId: z.string().uuid().nullable(),
    period: z.enum(["daily", "monthly"]),
    limitType: z.enum(["tokens", "cost", "both"]),
    maxTokens: z.number().int().positive().nullable(),
    maxCostMicroCents: z.number().int().positive().nullable(),
    startsAt: z.date(),
    endsAt: z.date().nullable(),
    enabled: z.boolean(),
  })
  .superRefine((limit, ctx) => {
    if (limit.target === "role" && !limit.roleId) {
      ctx.addIssue({ code: "custom", path: ["roleId"], message: "A role limit needs a role" })
    }
    if (limit.target === "department" && !limit.departmentId) {
      ctx.addIssue({ code: "custom", path: ["departmentId"], message: "A department limit needs a department" })
    }
    if ((limit.limitType === "tokens" || limit.limitType === "both") && limit.maxTokens === null) {
      ctx.addIssue({ code: "custom", path: ["maxTokens"], message: "Set a maximum token count" })
    }
    if ((limit.limitType === "cost" || limit.limitType === "both") && limit.maxCostMicroCents === null) {
      ctx.addIssue({ code: "custom", path: ["maxCostMicroCents"], message: "Set a maximum cost" })
    }
    if (limit.endsAt && limit.endsAt.getTime() <= limit.startsAt.getTime()) {
      ctx.addIssue({ code: "custom", path: ["endsAt"], message: "End date must be after the start date" })
    }
  })

function pick<T>(value: T | null | undefined, fallback: T | null): T | null {
  return value === undefined ? fallback : value
}

export function normaliseTokenLimit(body: UpdateTokenLimitBody, existing: TokenLimitRow | null): NormalisedTokenLimit {
  const target = body.target ?? (existing?.target as NormalisedTokenLimit["target"] | undefined) ?? "global"
  const limitType = body.limitType ?? (existing?.limitType as NormalisedTokenLimit["limitType"] | undefined) ?? "tokens"
  const startsAt = body.startsAt ? new Date(body.startsAt) : existing?.startsAt
  const endsAt = body.endsAt === undefined ? (existing?.endsAt ?? null) : body.endsAt ? new Date(body.endsAt) : null

  const candidate = {
    name: body.name ?? existing?.name ?? "",
    target,
    roleId: target === "role" ? pick(body.roleId, existing?.roleId ?? null) : null,
    departmentId: target === "department" ? pick(body.departmentId, existing?.departmentId ?? null) : null,
    period: body.period ?? (existing?.period as NormalisedTokenLimit["period"] | undefined) ?? "monthly",
    limitType,
    maxTokens: limitType === "cost" ? null : pick(body.maxTokens, existing?.maxTokens ?? null),
    maxCostMicroCents:
      limitType === "tokens" ? null : pick(body.maxCostMicroCents, existing?.maxCostMicroCents ?? null),
    startsAt,
    endsAt,
    enabled: body.enabled ?? existing?.enabled ?? true,
  }

  const parsed = NormalisedTokenLimitSchema.safeParse(candidate)
  if (!parsed.success) {
    throw issuesValidationError(parsed.error)
  }
  return parsed.data
}

export async function assertTokenLimitTargetsExist(tenantId: string, limit: NormalisedTokenLimit): Promise<void> {
  if (limit.target === "role" && limit.roleId) {
    const [role] = await db()
      .select({ id: roleTable.id })
      .from(roleTable)
      .where(and(eq(roleTable.tenantId, tenantId), eq(roleTable.id, limit.roleId)))
      .limit(1)
    if (!role) throw validationError("roleId", "Role not found")
  }
  if (limit.target === "department" && limit.departmentId) {
    const department = await getDepartmentById(tenantId, limit.departmentId)
    if (!department) throw validationError("departmentId", "Department not found")
  }
}

export function tokenLimitAuditSnapshot(row: TokenLimitRow | NormalisedTokenLimit): Record<string, unknown> {
  return {
    name: row.name,
    target: row.target,
    roleId: row.roleId ?? null,
    departmentId: row.departmentId ?? null,
    period: row.period,
    limitType: row.limitType,
    maxTokens: row.maxTokens ?? null,
    maxCostMicroCents: row.maxCostMicroCents ?? null,
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt ? row.endsAt.toISOString() : null,
    enabled: row.enabled,
  }
}

export async function withUniqueLimitName<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write()
  } catch (error) {
    if (isUniqueViolation(error)) throw new ApiError(409, "A limit with this name already exists")
    throw error
  }
}

export function isUniqueViolation(error: unknown): boolean {
  if (!error || typeof error !== "object") return false
  const code = (error as { code?: unknown }).code
  const causeCode = (error as { cause?: { code?: unknown } }).cause?.code
  return code === "23505" || causeCode === "23505"
}
