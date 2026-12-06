import { and, eq, isNull, or, sql } from "drizzle-orm"
import { db, withTenantDbTransaction } from "#db"
import { upsertGatewayBudgetPolicy } from "#lib/server/gateway-budget-policy-admin.ts"
import {
  GATEWAY_BUDGET_POLICY_VERSION,
  gatewayBudgetPolicyPeriodTypes,
  gatewayBudgetPolicyScopeTypes,
  gatewayBudgetPolicyTable,
  integrationAccessKeyTable,
  type GatewayBudgetPolicyPeriodType,
  type GatewayBudgetPolicyScopeType,
} from "#schema"

export const GATEWAY_BUDGET_POLICY_STORE_BOUNDARY = {
  serverOnly: true,
  dbBacked: true,
  connectorCredentialsTouched: false,
  rawPromptStored: false,
  rawBodyStored: false,
  arbitraryJsonPolicyBagsStored: false,
  policyVersion: GATEWAY_BUDGET_POLICY_VERSION,
  tableName: "gateway_budget_policy",
} as const

export type GatewayBudgetPolicyStoreQuery = {
  tenantId: string
  integrationAccessKeyId?: string | null
  clientSuppliedTenantId?: string | null
  clientSuppliedUserId?: string | null
  clientSuppliedBudgetAuthority?: string | null
}

export type GatewayBudgetPolicySafeEntry = {
  scopeType: GatewayBudgetPolicyScopeType
  integrationAccessKeyId: string | null
  provider: string | null
  model: string | null
  periodType: GatewayBudgetPolicyPeriodType
  requestLimit: number | null
  tokenLimit: number | null
  estimatedCostLimitMicroCents: number | null
  hardLimitEnabled: boolean
  policyVersion: string
}

export type GatewayBudgetPolicyStoreResult =
  | {
      ok: true
      empty: boolean
      policyVersion: string
      policies: GatewayBudgetPolicySafeEntry[]
    }
  | {
      ok: false
      reasonCode:
        | "missing_trusted_tenant"
        | "client_authority_rejected"
        | "invalid_integration_access_key"
        | "query_failed"
    }

export type GatewayBudgetPolicyRow = {
  scopeType: string
  integrationAccessKeyId: string | null
  provider: string | null
  model: string | null
  periodType: string
  requestLimit: number | null
  tokenLimit: number | null
  estimatedCostLimitMicroCents: number | null
  hardLimitEnabled: boolean
  enabled: boolean
  policyVersion: string
}

export type GatewayBudgetPolicyDb = {
  select: (fields: {
    scopeType: typeof gatewayBudgetPolicyTable.scopeType
    integrationAccessKeyId: typeof gatewayBudgetPolicyTable.integrationAccessKeyId
    provider: typeof gatewayBudgetPolicyTable.provider
    model: typeof gatewayBudgetPolicyTable.model
    periodType: typeof gatewayBudgetPolicyTable.periodType
    requestLimit: typeof gatewayBudgetPolicyTable.requestLimit
    tokenLimit: typeof gatewayBudgetPolicyTable.tokenLimit
    estimatedCostLimitMicroCents: typeof gatewayBudgetPolicyTable.estimatedCostLimitMicroCents
    hardLimitEnabled: typeof gatewayBudgetPolicyTable.hardLimitEnabled
    enabled: typeof gatewayBudgetPolicyTable.enabled
    policyVersion: typeof gatewayBudgetPolicyTable.policyVersion
  }) => {
    from: (table: typeof gatewayBudgetPolicyTable) => {
      where: (condition: unknown) => Promise<GatewayBudgetPolicyRow[]> | GatewayBudgetPolicyRow[]
    }
  }
}

export type ListGatewayBudgetPolicyDeps = {
  db?: () => GatewayBudgetPolicyDb
}

export type GatewayBudgetUsageSnapshot = {
  requestCount: number
  tokenCount: number
  estimatedCostMicroCents: number
}

export type GatewayBudgetEstimatedImpact = {
  requestCount: number
  tokenCount: number
  estimatedCostMicroCents: number
}

export type GatewayBudgetDenyClass =
  | "missing_trusted_tenant"
  | "client_authority_rejected"
  | "budget_exceeded"
  | "store_unavailable"
  | "insufficient_estimate"

export type GatewayBudgetDecision =
  | { kind: "disabled" }
  | { kind: "no_policy" }
  | { kind: "allow"; appliedScope: GatewayBudgetPolicyScopeType }
  | {
      kind: "deny"
      class: GatewayBudgetDenyClass
      safeCode: string
      safeMessage: string
      requestLogOutcome: "client_error" | "gateway_error"
      requestLogErrorClass: "validation" | "internal"
    }

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function nonEmpty(value: string | null | undefined): boolean {
  return typeof value === "string" && value.trim().length > 0
}

function isScopeType(value: string): value is GatewayBudgetPolicyScopeType {
  return (gatewayBudgetPolicyScopeTypes as readonly string[]).includes(value)
}

function isPeriodType(value: string): value is GatewayBudgetPolicyPeriodType {
  return (gatewayBudgetPolicyPeriodTypes as readonly string[]).includes(value)
}

function normalizeOptionalName(raw: string | null | undefined, maxLen: number): string | null {
  if (raw == null) return null
  const trimmed = raw.trim().toLowerCase()
  if (trimmed.length === 0 || trimmed.length > maxLen) return null
  if (!/^[a-z0-9_./:-]+$/.test(trimmed)) return null
  if (trimmed.includes("..") || trimmed.startsWith("/") || trimmed.startsWith(".")) return null
  return trimmed
}

function safeDeny(className: GatewayBudgetDenyClass): Extract<GatewayBudgetDecision, { kind: "deny" }> {
  const mapping: Record<
    GatewayBudgetDenyClass,
    {
      safeCode: string
      safeMessage: string
      requestLogOutcome: "client_error" | "gateway_error"
      requestLogErrorClass: "validation" | "internal"
    }
  > = {
    missing_trusted_tenant: {
      safeCode: "budget_missing_tenant",
      safeMessage: "Trusted tenant context is required",
      requestLogOutcome: "client_error",
      requestLogErrorClass: "validation",
    },
    client_authority_rejected: {
      safeCode: "budget_client_authority_rejected",
      safeMessage: "Client-supplied tenant, user, or budget authority is not accepted",
      requestLogOutcome: "client_error",
      requestLogErrorClass: "validation",
    },
    budget_exceeded: {
      safeCode: "budget_exceeded",
      safeMessage: "Configured budget limit would be exceeded",
      requestLogOutcome: "client_error",
      requestLogErrorClass: "validation",
    },
    store_unavailable: {
      safeCode: "budget_store_unavailable",
      safeMessage: "Budget policy store is unavailable",
      requestLogOutcome: "gateway_error",
      requestLogErrorClass: "internal",
    },
    insufficient_estimate: {
      safeCode: "budget_insufficient_estimate",
      safeMessage: "Budget estimate is insufficient for enforcement",
      requestLogOutcome: "gateway_error",
      requestLogErrorClass: "internal",
    },
  }
  const mapped = mapping[className]
  return {
    kind: "deny",
    class: className,
    safeCode: mapped.safeCode,
    safeMessage: mapped.safeMessage,
    requestLogOutcome: mapped.requestLogOutcome,
    requestLogErrorClass: mapped.requestLogErrorClass,
  }
}

export function getGatewayBudgetPolicyStoreBoundary() {
  return GATEWAY_BUDGET_POLICY_STORE_BOUNDARY
}

export type GatewayBudgetPolicyMatch = {
  periodType?: GatewayBudgetPolicyPeriodType | null
  provider?: string | null
  model?: string | null
}

function policySpecificityScore(policy: GatewayBudgetPolicySafeEntry): number {
  let score = 0
  if (policy.provider != null) score += 2
  if (policy.model != null) score += 1
  return score
}

function policyMatchesRequest(
  policy: GatewayBudgetPolicySafeEntry,
  match: GatewayBudgetPolicyMatch | undefined,
): boolean {
  if (!match) return true
  if (match.periodType && policy.periodType !== match.periodType) return false
  const requestProvider = normalizeOptionalName(match.provider, 128)
  const requestModel = normalizeOptionalName(match.model, 256)
  if (policy.provider != null) {
    if (requestProvider == null || policy.provider !== requestProvider) return false
  }
  if (policy.model != null) {
    if (requestModel == null || policy.model !== requestModel) return false
  }
  return true
}

function pickMostSpecificPolicy(policies: GatewayBudgetPolicySafeEntry[]): GatewayBudgetPolicySafeEntry | null {
  if (policies.length === 0) return null
  return [...policies].sort((a, b) => policySpecificityScore(b) - policySpecificityScore(a))[0] ?? null
}

export function selectEffectiveBudgetPolicy(
  policies: GatewayBudgetPolicySafeEntry[],
  integrationAccessKeyId: string | null | undefined,
  match?: GatewayBudgetPolicyMatch,
): GatewayBudgetPolicySafeEntry | null {
  const keyId = nonEmpty(integrationAccessKeyId) ? integrationAccessKeyId!.trim() : null
  if (keyId) {
    const keyPolicies = policies.filter(
      (policy) =>
        policy.scopeType === "integration_key" &&
        policy.integrationAccessKeyId === keyId &&
        policyMatchesRequest(policy, match),
    )
    const keyPolicy = pickMostSpecificPolicy(keyPolicies)
    if (keyPolicy) return keyPolicy
  }
  const tenantPolicies = policies.filter(
    (policy) => policy.scopeType === "tenant" && policyMatchesRequest(policy, match),
  )
  return pickMostSpecificPolicy(tenantPolicies)
}

export function decideInsufficientBudgetEstimate(input: {
  enabled: boolean
  trustedTenantId?: string | null
  policy: GatewayBudgetPolicySafeEntry | null
  estimateAvailable: boolean
}): GatewayBudgetDecision | null {
  if (!input.enabled) return { kind: "disabled" }
  if (!nonEmpty(input.trustedTenantId)) return safeDeny("missing_trusted_tenant")
  if (!input.policy) return { kind: "no_policy" }
  if (!input.estimateAvailable && input.policy.hardLimitEnabled) {
    if (input.policy.tokenLimit != null || input.policy.estimatedCostLimitMicroCents != null) {
      return safeDeny("insufficient_estimate")
    }
  }
  return null
}

export function decideGatewayBudgetPolicy(input: {
  enabled: boolean
  trustedTenantId?: string | null
  clientSuppliedTenantId?: string | null
  clientSuppliedUserId?: string | null
  clientSuppliedBudgetAuthority?: string | null
  policy: GatewayBudgetPolicySafeEntry | null
  usage: GatewayBudgetUsageSnapshot
  estimatedImpact: GatewayBudgetEstimatedImpact
}): GatewayBudgetDecision {
  if (!input.enabled) return { kind: "disabled" }
  if (!nonEmpty(input.trustedTenantId)) return safeDeny("missing_trusted_tenant")
  if (
    nonEmpty(input.clientSuppliedTenantId) ||
    nonEmpty(input.clientSuppliedUserId) ||
    nonEmpty(input.clientSuppliedBudgetAuthority)
  ) {
    return safeDeny("client_authority_rejected")
  }
  if (!input.policy) return { kind: "no_policy" }

  const projectedRequests = input.usage.requestCount + input.estimatedImpact.requestCount
  const projectedTokens = input.usage.tokenCount + input.estimatedImpact.tokenCount
  const projectedCost = input.usage.estimatedCostMicroCents + input.estimatedImpact.estimatedCostMicroCents

  if (
    input.policy.requestLimit != null &&
    projectedRequests > input.policy.requestLimit &&
    input.policy.hardLimitEnabled
  ) {
    return safeDeny("budget_exceeded")
  }
  if (input.policy.tokenLimit != null && projectedTokens > input.policy.tokenLimit && input.policy.hardLimitEnabled) {
    return safeDeny("budget_exceeded")
  }
  if (
    input.policy.estimatedCostLimitMicroCents != null &&
    projectedCost > input.policy.estimatedCostLimitMicroCents &&
    input.policy.hardLimitEnabled
  ) {
    return safeDeny("budget_exceeded")
  }

  return { kind: "allow", appliedScope: input.policy.scopeType }
}

export async function listGatewayBudgetPolicies(
  query: GatewayBudgetPolicyStoreQuery,
  deps: ListGatewayBudgetPolicyDeps = {},
): Promise<GatewayBudgetPolicyStoreResult> {
  if (!nonEmpty(query.tenantId)) {
    return { ok: false, reasonCode: "missing_trusted_tenant" }
  }
  if (
    nonEmpty(query.clientSuppliedTenantId) ||
    nonEmpty(query.clientSuppliedUserId) ||
    nonEmpty(query.clientSuppliedBudgetAuthority)
  ) {
    return { ok: false, reasonCode: "client_authority_rejected" }
  }

  const keyId = nonEmpty(query.integrationAccessKeyId) ? query.integrationAccessKeyId!.trim() : null
  if (keyId && !UUID_RE.test(keyId)) {
    return { ok: false, reasonCode: "invalid_integration_access_key" }
  }

  const database = deps.db ?? (db as unknown as () => GatewayBudgetPolicyDb)

  try {
    const scopeCondition = keyId
      ? or(
          and(
            eq(gatewayBudgetPolicyTable.scopeType, "tenant"),
            isNull(gatewayBudgetPolicyTable.integrationAccessKeyId),
          ),
          and(
            eq(gatewayBudgetPolicyTable.scopeType, "integration_key"),
            eq(gatewayBudgetPolicyTable.integrationAccessKeyId, keyId),
          ),
        )
      : and(eq(gatewayBudgetPolicyTable.scopeType, "tenant"), isNull(gatewayBudgetPolicyTable.integrationAccessKeyId))

    const rows = await database()
      .select({
        scopeType: gatewayBudgetPolicyTable.scopeType,
        integrationAccessKeyId: gatewayBudgetPolicyTable.integrationAccessKeyId,
        provider: gatewayBudgetPolicyTable.provider,
        model: gatewayBudgetPolicyTable.model,
        periodType: gatewayBudgetPolicyTable.periodType,
        requestLimit: gatewayBudgetPolicyTable.requestLimit,
        tokenLimit: gatewayBudgetPolicyTable.tokenLimit,
        estimatedCostLimitMicroCents: gatewayBudgetPolicyTable.estimatedCostLimitMicroCents,
        hardLimitEnabled: gatewayBudgetPolicyTable.hardLimitEnabled,
        enabled: gatewayBudgetPolicyTable.enabled,
        policyVersion: gatewayBudgetPolicyTable.policyVersion,
      })
      .from(gatewayBudgetPolicyTable)
      .where(
        and(
          eq(gatewayBudgetPolicyTable.tenantId, query.tenantId),
          eq(gatewayBudgetPolicyTable.enabled, true),
          scopeCondition,
        ),
      )

    const policies: GatewayBudgetPolicySafeEntry[] = []
    for (const row of rows) {
      if (!row.enabled) continue
      if (!isScopeType(row.scopeType) || !isPeriodType(row.periodType)) continue
      if (row.scopeType === "tenant" && row.integrationAccessKeyId != null) continue
      if (row.scopeType === "integration_key" && !nonEmpty(row.integrationAccessKeyId)) continue
      if (row.requestLimit == null && row.tokenLimit == null && row.estimatedCostLimitMicroCents == null) {
        continue
      }
      policies.push({
        scopeType: row.scopeType,
        integrationAccessKeyId: row.integrationAccessKeyId,
        provider: normalizeOptionalName(row.provider, 128),
        model: normalizeOptionalName(row.model, 256),
        periodType: row.periodType,
        requestLimit: row.requestLimit,
        tokenLimit: row.tokenLimit,
        estimatedCostLimitMicroCents: row.estimatedCostLimitMicroCents,
        hardLimitEnabled: row.hardLimitEnabled,
        policyVersion: row.policyVersion || GATEWAY_BUDGET_POLICY_VERSION,
      })
    }

    return {
      ok: true,
      empty: policies.length === 0,
      policyVersion: GATEWAY_BUDGET_POLICY_VERSION,
      policies,
    }
  } catch {
    return { ok: false, reasonCode: "query_failed" }
  }
}

export type GatewayBudgetPolicyAdminEntry = GatewayBudgetPolicySafeEntry & {
  id: string
  enabled: boolean
  userId: string | null
  roleId: string | null
  departmentId: string | null
}

export type GatewayBudgetPolicyAdminListResult =
  | {
      ok: true
      empty: boolean
      policyVersion: string
      policies: GatewayBudgetPolicyAdminEntry[]
    }
  | {
      ok: false
      reasonCode: "missing_trusted_tenant" | "invalid_integration_access_key" | "query_failed"
    }

export type UpsertGatewayBudgetRequestCountInput = {
  tenantId: string
  integrationAccessKeyId: string
  periodType: GatewayBudgetPolicyPeriodType
  requestLimit: number | null
  hardLimitEnabled?: boolean
  enabled?: boolean
  provider?: string | null
  model?: string | null
  tokenLimit?: number | null
  estimatedCostLimitMicroCents?: number | null
}

export type UpsertGatewayBudgetRequestCountResult =
  | { ok: true; policy: GatewayBudgetPolicyAdminEntry }
  | {
      ok: false
      reasonCode: "missing_trusted_tenant" | "invalid_integration_access_key" | "invalid_limits" | "write_failed"
    }

export type DeleteGatewayBudgetPolicyResult =
  | { ok: true; deleted: true }
  | {
      ok: false
      reasonCode: "missing_trusted_tenant" | "invalid_policy_id" | "not_found" | "write_failed"
    }

export async function listGatewayBudgetPoliciesForAdmin(query: {
  tenantId: string
  integrationAccessKeyId?: string | null
  policyId?: string
}): Promise<GatewayBudgetPolicyAdminListResult> {
  if (!nonEmpty(query.tenantId)) {
    return { ok: false, reasonCode: "missing_trusted_tenant" }
  }
  const keyId = nonEmpty(query.integrationAccessKeyId) ? query.integrationAccessKeyId!.trim() : null
  if (keyId && !UUID_RE.test(keyId)) {
    return { ok: false, reasonCode: "invalid_integration_access_key" }
  }

  try {
    const conditions = [eq(gatewayBudgetPolicyTable.tenantId, query.tenantId)]
    if (keyId) {
      conditions.push(eq(gatewayBudgetPolicyTable.integrationAccessKeyId, keyId))
    }
    if (query.policyId) {
      conditions.push(eq(gatewayBudgetPolicyTable.id, query.policyId))
    }
    const rows = await db()
      .select({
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
      })
      .from(gatewayBudgetPolicyTable)
      .where(and(...conditions))

    const policies: GatewayBudgetPolicyAdminEntry[] = []
    for (const row of rows) {
      if (!isScopeType(row.scopeType) || !isPeriodType(row.periodType)) continue
      policies.push({
        id: row.id,
        scopeType: row.scopeType,
        integrationAccessKeyId: row.integrationAccessKeyId,
        userId: row.userId,
        roleId: row.roleId,
        departmentId: row.departmentId,
        provider: normalizeOptionalName(row.provider, 128),
        model: normalizeOptionalName(row.model, 256),
        periodType: row.periodType,
        requestLimit: row.requestLimit,
        tokenLimit: row.tokenLimit,
        estimatedCostLimitMicroCents: row.estimatedCostLimitMicroCents,
        hardLimitEnabled: row.hardLimitEnabled,
        enabled: row.enabled,
        policyVersion: row.policyVersion || GATEWAY_BUDGET_POLICY_VERSION,
      })
    }

    return {
      ok: true,
      empty: policies.length === 0,
      policyVersion: GATEWAY_BUDGET_POLICY_VERSION,
      policies,
    }
  } catch {
    return { ok: false, reasonCode: "query_failed" }
  }
}

export async function upsertGatewayBudgetRequestCountPolicy(
  input: UpsertGatewayBudgetRequestCountInput,
): Promise<UpsertGatewayBudgetRequestCountResult> {
  if (!nonEmpty(input.tenantId)) {
    return { ok: false, reasonCode: "missing_trusted_tenant" }
  }
  if (!UUID_RE.test(input.integrationAccessKeyId)) {
    return { ok: false, reasonCode: "invalid_integration_access_key" }
  }
  const result = await upsertGatewayBudgetPolicy({
    ...input,
    scope: { scopeType: "integration_key", integrationAccessKeyId: input.integrationAccessKeyId },
  })
  if (result.ok) return result
  switch (result.reasonCode) {
    case "invalid_integration_access_key":
    case "invalid_limits":
    case "missing_trusted_tenant":
      return { ok: false, reasonCode: result.reasonCode }
    default:
      return { ok: false, reasonCode: "write_failed" }
  }
}

export async function deleteGatewayBudgetPolicyForAdmin(input: {
  tenantId: string
  policyId: string
}): Promise<DeleteGatewayBudgetPolicyResult> {
  if (!nonEmpty(input.tenantId)) {
    return { ok: false, reasonCode: "missing_trusted_tenant" }
  }
  if (!UUID_RE.test(input.policyId)) {
    return { ok: false, reasonCode: "invalid_policy_id" }
  }
  try {
    const deleted = await withTenantDbTransaction(input.tenantId, async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${input.tenantId}, 172))`)
      return tx
        .delete(gatewayBudgetPolicyTable)
        .where(
          and(eq(gatewayBudgetPolicyTable.id, input.policyId), eq(gatewayBudgetPolicyTable.tenantId, input.tenantId)),
        )
        .returning({ id: gatewayBudgetPolicyTable.id })
    })
    if (deleted.length === 0) {
      return { ok: false, reasonCode: "not_found" }
    }
    return { ok: true, deleted: true }
  } catch {
    return { ok: false, reasonCode: "write_failed" }
  }
}
