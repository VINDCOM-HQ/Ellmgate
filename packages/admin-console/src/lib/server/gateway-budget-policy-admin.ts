import { and, eq, isNull, sql, type SQL } from "drizzle-orm"
import type { AnyPgColumn } from "drizzle-orm/pg-core"
import { withTenantDbTransaction } from "#db"
import {
  GATEWAY_BUDGET_POLICY_VERSION,
  departmentTable,
  gatewayBudgetPolicyPeriodTypes,
  gatewayBudgetPolicyTable,
  integrationAccessKeyTable,
  roleTable,
  userTable,
  type GatewayBudgetPolicyPeriodType,
  type GatewayBudgetPolicyScopeType,
} from "#schema"

export type GatewayBudgetPolicyScope =
  | { readonly scopeType: "tenant" }
  | { readonly scopeType: "integration_key"; readonly integrationAccessKeyId: string }
  | { readonly scopeType: "user"; readonly userId: string }
  | { readonly scopeType: "role"; readonly roleId: string }
  | { readonly scopeType: "department"; readonly departmentId: string }

export type UpsertGatewayBudgetPolicyInput = {
  tenantId: string
  scope: GatewayBudgetPolicyScope
  periodType: GatewayBudgetPolicyPeriodType
  requestLimit: number | null
  tokenLimit?: number | null
  estimatedCostLimitMicroCents?: number | null
  hardLimitEnabled?: boolean
  enabled?: boolean
  provider?: string | null
  model?: string | null
}

export type GatewayBudgetPolicyAdminRow = {
  id: string
  scopeType: GatewayBudgetPolicyScopeType
  integrationAccessKeyId: string | null
  userId: string | null
  roleId: string | null
  departmentId: string | null
  provider: string | null
  model: string | null
  periodType: GatewayBudgetPolicyPeriodType
  requestLimit: number | null
  tokenLimit: number | null
  estimatedCostLimitMicroCents: number | null
  hardLimitEnabled: boolean
  enabled: boolean
  policyVersion: string
}

export type UpsertGatewayBudgetPolicyResult =
  | { ok: true; policy: GatewayBudgetPolicyAdminRow }
  | {
      ok: false
      reasonCode:
        | "missing_trusted_tenant"
        | "invalid_integration_access_key"
        | "invalid_budget_user"
        | "invalid_budget_role"
        | "invalid_budget_department"
        | "invalid_limits"
        | "write_failed"
    }

type Tx = Parameters<Parameters<typeof withTenantDbTransaction>[1]>[0]

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const NAME_RE = /^[a-z0-9_./:-]+$/

export function normaliseBudgetName(raw: string | null | undefined, maxLen: number): string | null {
  if (raw == null) return null
  const trimmed = raw.trim().toLowerCase()
  if (trimmed.length === 0 || trimmed.length > maxLen || !NAME_RE.test(trimmed)) return null
  if (trimmed.includes("..") || trimmed.startsWith("/") || trimmed.startsWith(".")) return null
  return trimmed
}

function scopeColumns(scope: GatewayBudgetPolicyScope) {
  return {
    scopeType: scope.scopeType,
    integrationAccessKeyId: scope.scopeType === "integration_key" ? scope.integrationAccessKeyId : null,
    userId: scope.scopeType === "user" ? scope.userId : null,
    roleId: scope.scopeType === "role" ? scope.roleId : null,
    departmentId: scope.scopeType === "department" ? scope.departmentId : null,
  }
}

function scopeSubjectId(scope: GatewayBudgetPolicyScope): string | null {
  const columns = scopeColumns(scope)
  return columns.integrationAccessKeyId ?? columns.userId ?? columns.roleId ?? columns.departmentId
}

const SUBJECT_REFUSAL = {
  tenant: "invalid_limits",
  integration_key: "invalid_integration_access_key",
  user: "invalid_budget_user",
  role: "invalid_budget_role",
  department: "invalid_budget_department",
} as const

async function subjectBelongsToTenant(tx: Tx, tenantId: string, scope: GatewayBudgetPolicyScope): Promise<boolean> {
  if (scope.scopeType === "tenant") return true
  const rows = await tenantSubjectRows(tx, tenantId, scope)
  return rows.length > 0
}

type SubjectScope = Exclude<GatewayBudgetPolicyScope, { readonly scopeType: "tenant" }>

function tenantSubjectRows(tx: Tx, tenantId: string, scope: SubjectScope) {
  switch (scope.scopeType) {
    case "integration_key":
      return tx
        .select({ id: integrationAccessKeyTable.id })
        .from(integrationAccessKeyTable)
        .where(
          and(
            eq(integrationAccessKeyTable.tenantId, tenantId),
            eq(integrationAccessKeyTable.id, scope.integrationAccessKeyId),
          ),
        )
        .limit(1)
    case "user":
      return tx
        .select({ id: userTable.id })
        .from(userTable)
        .where(and(eq(userTable.tenantId, tenantId), eq(userTable.id, scope.userId)))
        .limit(1)
    case "role":
      return tx
        .select({ id: roleTable.id })
        .from(roleTable)
        .where(and(eq(roleTable.tenantId, tenantId), eq(roleTable.id, scope.roleId)))
        .limit(1)
    case "department":
      return tx
        .select({ id: departmentTable.id })
        .from(departmentTable)
        .where(and(eq(departmentTable.tenantId, tenantId), eq(departmentTable.id, scope.departmentId)))
        .limit(1)
  }
}

function nullableMatch(column: AnyPgColumn, value: string | null): SQL {
  return value == null ? isNull(column) : eq(column, value)
}

function validLimits(input: UpsertGatewayBudgetPolicyInput): boolean {
  const limits = [input.requestLimit, input.tokenLimit ?? null, input.estimatedCostLimitMicroCents ?? null]
  return (
    limits.some((value) => value != null) &&
    limits.every((value) => value == null || (Number.isSafeInteger(value) && value > 0)) &&
    (gatewayBudgetPolicyPeriodTypes as readonly string[]).includes(input.periodType)
  )
}

const RETURNING = {
  id: gatewayBudgetPolicyTable.id,
  scopeType: gatewayBudgetPolicyTable.scopeType,
  integrationAccessKeyId: gatewayBudgetPolicyTable.integrationAccessKeyId,
  userId: gatewayBudgetPolicyTable.userId,
  roleId: gatewayBudgetPolicyTable.roleId,
  departmentId: gatewayBudgetPolicyTable.departmentId,
  provider: gatewayBudgetPolicyTable.provider,
  model: gatewayBudgetPolicyTable.model,
  periodType: gatewayBudgetPolicyTable.periodType,
  requestLimit: gatewayBudgetPolicyTable.requestLimit,
  tokenLimit: gatewayBudgetPolicyTable.tokenLimit,
  estimatedCostLimitMicroCents: gatewayBudgetPolicyTable.estimatedCostLimitMicroCents,
  hardLimitEnabled: gatewayBudgetPolicyTable.hardLimitEnabled,
  enabled: gatewayBudgetPolicyTable.enabled,
  policyVersion: gatewayBudgetPolicyTable.policyVersion,
}

export async function upsertGatewayBudgetPolicy(
  input: UpsertGatewayBudgetPolicyInput,
): Promise<UpsertGatewayBudgetPolicyResult> {
  if (input.tenantId.trim().length === 0) return { ok: false, reasonCode: "missing_trusted_tenant" }
  const subjectId = scopeSubjectId(input.scope)
  if (input.scope.scopeType !== "tenant" && (subjectId == null || !UUID_RE.test(subjectId))) {
    return { ok: false, reasonCode: SUBJECT_REFUSAL[input.scope.scopeType] }
  }
  if (!validLimits(input)) return { ok: false, reasonCode: "invalid_limits" }
  const provider = normaliseBudgetName(input.provider, 128)
  const model = normaliseBudgetName(input.model, 256)
  const columns = scopeColumns(input.scope)
  const values = {
    requestLimit: input.requestLimit,
    tokenLimit: input.tokenLimit ?? null,
    estimatedCostLimitMicroCents: input.estimatedCostLimitMicroCents ?? null,
    hardLimitEnabled: input.hardLimitEnabled ?? true,
    enabled: input.enabled ?? true,
    policyVersion: GATEWAY_BUDGET_POLICY_VERSION,
  }
  try {
    return await withTenantDbTransaction(input.tenantId, async (tx): Promise<UpsertGatewayBudgetPolicyResult> => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${input.tenantId}, 172))`)
      if (!(await subjectBelongsToTenant(tx, input.tenantId, input.scope))) {
        return { ok: false, reasonCode: SUBJECT_REFUSAL[input.scope.scopeType] }
      }
      const [existing] = await tx
        .select({ id: gatewayBudgetPolicyTable.id })
        .from(gatewayBudgetPolicyTable)
        .where(
          and(
            eq(gatewayBudgetPolicyTable.tenantId, input.tenantId),
            eq(gatewayBudgetPolicyTable.scopeType, columns.scopeType),
            nullableMatch(gatewayBudgetPolicyTable.integrationAccessKeyId, columns.integrationAccessKeyId),
            nullableMatch(gatewayBudgetPolicyTable.userId, columns.userId),
            nullableMatch(gatewayBudgetPolicyTable.roleId, columns.roleId),
            nullableMatch(gatewayBudgetPolicyTable.departmentId, columns.departmentId),
            eq(gatewayBudgetPolicyTable.periodType, input.periodType),
            nullableMatch(gatewayBudgetPolicyTable.provider, provider),
            nullableMatch(gatewayBudgetPolicyTable.model, model),
          ),
        )
        .limit(1)
      const [row] = existing
        ? await tx
            .update(gatewayBudgetPolicyTable)
            .set(values)
            .where(
              and(eq(gatewayBudgetPolicyTable.id, existing.id), eq(gatewayBudgetPolicyTable.tenantId, input.tenantId)),
            )
            .returning(RETURNING)
        : await tx
            .insert(gatewayBudgetPolicyTable)
            .values({ tenantId: input.tenantId, ...columns, provider, model, periodType: input.periodType, ...values })
            .returning(RETURNING)
      if (!row) return { ok: false, reasonCode: "write_failed" }
      return {
        ok: true,
        policy: {
          ...row,
          scopeType: row.scopeType,
          periodType: row.periodType,
          policyVersion: row.policyVersion || GATEWAY_BUDGET_POLICY_VERSION,
        },
      }
    })
  } catch {
    return { ok: false, reasonCode: "write_failed" }
  }
}
