import { z } from "zod"

export const UserRowSchema = z.object({ id: z.string(), email: z.string(), displayName: z.string() })

export type UserRow = z.infer<typeof UserRowSchema>

export const TokenLimitRowSchema = z.object({
  id: z.string(),
  name: z.string(),
  target: z.string(),
  roleId: z.string().nullish(),
  departmentId: z.string().nullish(),
  period: z.string(),
  limitType: z.string(),
  maxTokens: z.number().nullish(),
  maxCostMicroCents: z.number().nullish(),
  startsAt: z.string(),
  endsAt: z.string().nullish(),
  enabled: z.boolean(),
})

export type TokenLimitRow = z.infer<typeof TokenLimitRowSchema>

export const GatewayBudgetUsageSchema = z.object({
  periodStart: z.string(),
  requests: z.number(),
  tokens: z.number(),
  costMicroCents: z.number(),
})

export type GatewayBudgetUsage = z.infer<typeof GatewayBudgetUsageSchema>

export const GatewayBudgetPolicyRowSchema = z.object({
  id: z.string(),
  scopeType: z.string(),
  integrationAccessKeyId: z.string().nullable(),
  userId: z.string().nullable(),
  roleId: z.string().nullable(),
  departmentId: z.string().nullable(),
  softLimitReachedAt: z.string().nullable(),
  periodType: z.string(),
  requestLimit: z.number().nullable(),
  tokenLimit: z.number().nullable(),
  estimatedCostLimitMicroCents: z.number().nullable(),
  provider: z.string().nullable(),
  model: z.string().nullable(),
  hardLimitEnabled: z.boolean(),
  enabled: z.boolean(),
  usage: GatewayBudgetUsageSchema.nullable().optional(),
})

export type GatewayBudgetPolicyRow = z.infer<typeof GatewayBudgetPolicyRowSchema>

export interface IntegrationKeyOption {
  id: string
  label: string
}

export const DepartmentRowSchema = z.object({ id: z.string(), name: z.string(), code: z.string() })

export type DepartmentRow = z.infer<typeof DepartmentRowSchema>

export interface GovernanceData {
  unassignedCostMicroCents: number
  topDepartments: Array<{ departmentId: string; departmentName: string; costMicroCents: number }>
  departmentsNearLimit: Array<{ departmentId: string; limitName: string; percentUsed: number; exceeded: boolean }>
}

export interface ReservationHealth {
  kind: string
  heldCount: number
  heldTokens: number
  heldCostMicroCents: number
  unpricedHeldCount: number
  oldestHeldAt: string | null
}

export const RoleRowSchema = z.object({ id: z.string(), name: z.string() })

export type RoleRow = z.infer<typeof RoleRowSchema>
