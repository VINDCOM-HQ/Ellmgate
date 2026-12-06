import { z } from "zod"

export const UserRowSchema = z.object({ id: z.string(), email: z.string(), displayName: z.string() })

export type UserRow = z.infer<typeof UserRowSchema>

export interface TokenLimitRow {
  id: string
  name: string
  target: string
  roleId?: string
  departmentId?: string
  period: string
  limitType: string
  maxTokens?: number
  maxCostMicroCents?: number
  startsAt: string
  endsAt?: string
  enabled: boolean
}

export interface GatewayBudgetPolicyRow {
  id: string
  scopeType: string
  integrationAccessKeyId: string | null
  userId: string | null
  roleId: string | null
  departmentId: string | null
  softLimitReachedAt: string | null
  periodType: string
  requestLimit: number | null
  tokenLimit: number | null
  estimatedCostLimitMicroCents: number | null
  provider: string | null
  model: string | null
  hardLimitEnabled: boolean
  enabled: boolean
}

export interface IntegrationKeyOption {
  id: string
  label: string
}

export interface DepartmentRow {
  id: string
  name: string
  code: string
}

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

export type GatewayBudgetScopeType = "tenant" | "integration_key" | "user" | "role" | "department"

export interface RoleRow {
  id: string
  name: string
}

export interface GatewayBudgetForm {
  scopeType: GatewayBudgetScopeType
  integrationAccessKeyId: string
  userId: string
  roleId: string
  departmentId: string
  periodType: string
  requestLimit: string
  tokenLimit: string
  costUsd: string
  provider: string
  model: string
  hardLimitEnabled: boolean
  enabled: boolean
}
