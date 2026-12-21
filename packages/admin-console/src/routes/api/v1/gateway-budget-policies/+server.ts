import { nowMs } from "@vindcom/admin-console-core/clock"
import { z } from "zod"
import { requireRole } from "#lib/server/auth.ts"
import { requireAnyPermission } from "#lib/server/department-auth.ts"
import { GATEWAY_BUDGET_READ_PERMISSIONS } from "#lib/access-permissions.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { ApiError, createdResponse, handleError, parseBody } from "#lib/server/api-utils.ts"
import { listGatewayBudgetPoliciesForAdmin } from "#lib/server/gateway-budget-policy-store.ts"
import { upsertGatewayBudgetPolicy, type GatewayBudgetPolicyScope } from "#lib/server/gateway-budget-policy-admin.ts"
import { gatewayBudgetPolicyPeriodTypes, gatewayBudgetPolicyScopeTypes } from "#schema"
import { listCurrentBudgetWarnings } from "#lib/server/gateway-budget-warning.ts"
import { budgetPeriodStart } from "#lib/server/gateway-budget-scope.ts"
import { readGatewayBudgetUsage } from "#lib/server/gateway-budget-usage.ts"
import { gatewayStoreRefusal } from "#lib/server/gateway-store-refusal.ts"
import type { RequestHandler } from "./$types"
import { createdOnce } from "#lib/server/created-once.ts"

const SubjectId = z.string().uuid()

const createSchema = z
  .object({
    scopeType: z.enum(gatewayBudgetPolicyScopeTypes).optional(),
    integrationAccessKeyId: SubjectId.optional(),
    userId: SubjectId.optional(),
    roleId: SubjectId.optional(),
    departmentId: SubjectId.optional(),
    periodType: z.enum(gatewayBudgetPolicyPeriodTypes),
    requestLimit: z.number().int().positive().nullable().optional(),
    hardLimitEnabled: z.boolean().optional(),
    enabled: z.boolean().optional(),
    provider: z.string().max(128).nullable().optional(),
    model: z.string().max(256).nullable().optional(),
    tokenLimit: z.number().int().positive().nullable().optional(),
    estimatedCostLimitMicroCents: z.number().int().positive().nullable().optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.requestLimit == null && value.tokenLimit == null && value.estimatedCostLimitMicroCents == null) {
      ctx.addIssue({ code: "custom", message: "at least one budget limit is required" })
    }
    const scopeType = value.scopeType ?? (value.integrationAccessKeyId ? "integration_key" : undefined)
    if (!scopeType) {
      ctx.addIssue({ code: "custom", path: ["scopeType"], message: "choose who the budget applies to" })
      return
    }
    const expected = SUBJECT_FIELD[scopeType]
    for (const field of SUBJECT_FIELDS) {
      const present = value[field] != null
      if (field === expected && !present) {
        ctx.addIssue({ code: "custom", path: [field], message: `${field} is required for this scope` })
      }
      if (field !== expected && present) {
        ctx.addIssue({ code: "custom", path: [field], message: `${field} does not apply to this scope` })
      }
    }
  })

const SUBJECT_FIELDS = ["integrationAccessKeyId", "userId", "roleId", "departmentId"] as const
const SUBJECT_FIELD: Readonly<
  Record<(typeof gatewayBudgetPolicyScopeTypes)[number], (typeof SUBJECT_FIELDS)[number] | null>
> = {
  tenant: null,
  integration_key: "integrationAccessKeyId",
  user: "userId",
  role: "roleId",
  department: "departmentId",
}

function scopeOf(body: z.infer<typeof createSchema>): GatewayBudgetPolicyScope {
  const scopeType = body.scopeType ?? "integration_key"
  if (scopeType === "integration_key") return { scopeType, integrationAccessKeyId: body.integrationAccessKeyId ?? "" }
  if (scopeType === "user") return { scopeType, userId: body.userId ?? "" }
  if (scopeType === "role") return { scopeType, roleId: body.roleId ?? "" }
  if (scopeType === "department") return { scopeType, departmentId: body.departmentId ?? "" }
  return { scopeType: "tenant" }
}

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    const auth = await requireAnyPermission(request, GATEWAY_BUDGET_READ_PERMISSIONS)
    const keyId = url.searchParams.get("integrationAccessKeyId")
    const result = await listGatewayBudgetPoliciesForAdmin({
      tenantId: auth.tenantId,
      integrationAccessKeyId: keyId,
    })
    if (!result.ok) {
      throw gatewayStoreRefusal(result.reasonCode)
    }
    const now = new Date(nowMs())
    const [warnings, usage] = await Promise.all([
      listCurrentBudgetWarnings(auth.tenantId, budgetPeriodStart("monthly", now)),
      readGatewayBudgetUsage(auth.tenantId, result.policies, now),
    ])
    const data = result.policies.map((policy) => {
      const periodStart = budgetPeriodStart(policy.periodType, now).toISOString()
      const warning = warnings.find((entry) => entry.policyId === policy.id && entry.periodStart === periodStart)
      return { ...policy, softLimitReachedAt: warning?.reachedAt ?? null, usage: usage.get(policy.id) ?? null }
    })
    return Response.json({ data })
  } catch (e) {
    return handleError(e)
  }
}

export const POST: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_usage")
    const body = await parseBody(request, createSchema)
    return await createdOnce("gateway-budget-policies", request, auth, body, async () => {
      const prior = await listGatewayBudgetPoliciesForAdmin({ tenantId: auth.tenantId })
      const result = await upsertGatewayBudgetPolicy({
        tenantId: auth.tenantId,
        scope: scopeOf(body),
        periodType: body.periodType,
        requestLimit: body.requestLimit ?? null,
        hardLimitEnabled: body.hardLimitEnabled,
        enabled: body.enabled,
        provider: body.provider,
        model: body.model,
        tokenLimit: body.tokenLimit ?? null,
        estimatedCostLimitMicroCents: body.estimatedCostLimitMicroCents ?? null,
      })
      if (!result.ok) {
        throw gatewayStoreRefusal(result.reasonCode)
      }
      const before = prior.ok ? (prior.policies.find((policy) => policy.id === result.policy.id) ?? null) : null
      await recordConsoleChange(auth, request, 201, { resourceId: result.policy.id, before, after: result.policy })
      return createdResponse(request, result.policy.id, { data: result.policy })
    })
  } catch (e) {
    return handleError(e)
  }
}
