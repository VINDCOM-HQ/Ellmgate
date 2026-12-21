import { z } from "zod"
import { and, eq } from "drizzle-orm"
import { db } from "#db"
import {
  departmentIdpRuleTable,
  departmentTable,
  gatewayBudgetPolicyTable,
  gatewayMcpToolAllowlistTable,
  roleTable,
  sandboxPolicyTable,
  tenantTable,
  tokenLimitTable,
} from "#schema"
import { ApiError } from "@vindcom/platform-core/http/api-error"
import { Department } from "@vindcom/platform-core/schemas/department"
import { AuditRecording } from "@vindcom/platform-core/schemas/audit-recording"
import { ROLE_WRITE_PERMISSIONS } from "#lib/access-permissions.ts"
import { DEPARTMENT_SCOPE_KEY } from "#lib/department-scope.ts"
import { DepartmentIdpRules } from "#lib/department-idp-rules.ts"
import { resolveActorUserId } from "../../actor-user"
import { requireRole, validateCsrf } from "../../auth"
import { readAuditDestinations, replaceAuditDestinations } from "../../audit-destinations"
import { ConfigPublisher } from "../../config-publisher"
import { ConsoleAccessHolders } from "../../console-access-holders"
import { requireAnyPermission } from "../../department-auth"
import { createIdpRule, getDepartmentById, getIdpRule, updateIdpRule, updateDepartment } from "../../department-utils"
import { upsertGatewayBudgetPolicy, type GatewayBudgetPolicyScope } from "../../gateway-budget-policy-admin"
import { listGatewayBudgetPoliciesForAdmin, type GatewayBudgetPolicyAdminEntry } from "../../gateway-budget-policy-store"
import {
  getGatewayMcpToolAllowlistEntryForAdmin,
  upsertGatewayMcpToolAllowlistEntry,
} from "../../gateway-mcp-tool-allowlist-store"
import { gatewayStoreRefusal } from "../../gateway-store-refusal"
import { requireIdentityProviderLicence } from "../../identity-provider-licence"
import { requireLicenseFeature } from "../../license-features"
import { ADVISOR_POLICY_KEY } from "../../role-write"
import { loadRole, patchRole, renameConflict, updateRoleSchema } from "../../role-patch"
import { createSandboxPolicySchema, updateSandboxPolicySchema } from "../../sandbox-policy-validation"
import {
  CreateTokenLimitBody,
  UpdateTokenLimitBody,
  assertTokenLimitTargetsExist,
  normaliseTokenLimit,
  withUniqueLimitName,
} from "../../token-limit-input"
import { ConsoleRestore } from "../target"

type Values = ConsoleRestore.Values

const EFFORT_POLICY_KEY = "effortPolicy"
const RESERVED_ROLE_KEYS: readonly string[] = [EFFORT_POLICY_KEY, DEPARTMENT_SCOPE_KEY, ADVISOR_POLICY_KEY]
const PG_UNIQUE_VIOLATION = "23505"

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function isUniqueViolation(error: unknown): boolean {
  if (!isRecord(error)) return false
  return error.code === PG_UNIQUE_VIOLATION || isUniqueViolation(error.cause)
}

function restoreRefusal(error: unknown): unknown {
  if (error instanceof ApiError && (error.status === 400 || error.status === 422)) {
    return ConsoleRestore.invalid(error.message, error.details ? { ...error.details } : undefined)
  }
  return error
}

async function validated<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    throw restoreRefusal(error)
  }
}

function conflict(message: string): ApiError {
  return new ApiError(409, message, "restore_conflict")
}

function noPublish(): Promise<void> {
  return Promise.resolve()
}

async function publish(tenantId: string, section: string): Promise<void> {
  await ConfigPublisher.publishConfigChanged(tenantId, section)
}

const ROLE_FIELDS = ["name", "entraGroupIds", "idpGroupIds", "permissions", "applicability"] as const

function isEmptyGroupList(value: unknown): boolean {
  return value === undefined || value === null || (Array.isArray(value) && value.length === 0)
}

function recordedRoleGroups(values: Values): Record<string, unknown> {
  if (!("idpGroupIds" in values) && !("entraGroupIds" in values)) return {}
  const legacy = values.entraGroupIds
  const useLegacy = isEmptyGroupList(values.idpGroupIds) && Array.isArray(legacy)
  return { idpGroupIds: useLegacy ? legacy : (values.idpGroupIds ?? []) }
}

export function roleUpdateOf(values: Values) {
  const permissions = values.permissions
  const settings = isRecord(permissions)
    ? {
        permissions: Object.fromEntries(Object.entries(permissions).filter(([key]) => !RESERVED_ROLE_KEYS.includes(key))),
        effortPolicy: permissions[EFFORT_POLICY_KEY] ?? null,
        departmentScopeId: permissions[DEPARTMENT_SCOPE_KEY] ?? null,
        advisorPolicy: permissions[ADVISOR_POLICY_KEY] ?? null,
      }
    : {}
  const plain = ConsoleRestore.pickDefined(values, ["name", "applicability"])
  return ConsoleRestore.parse(updateRoleSchema, { ...plain, ...recordedRoleGroups(values), ...settings })
}

const roles: ConsoleRestore.Target = {
  resource: "roles",
  authorize: ConsoleRestore.permission(ROLE_WRITE_PERMISSIONS),
  fields: ROLE_FIELDS,
  secretFields: [],
  recreate: false,
  current: async (tenantId, resourceKey) => {
    const id = ConsoleRestore.key(resourceKey)
    await ConsoleRestore.lockRows(roleTable, and(eq(roleTable.id, id), eq(roleTable.tenantId, tenantId)))
    return (await loadRole(db(), tenantId, id)) ?? null
  },
  apply: async ({ actor, request, resourceKey, values }) => {
    const body = roleUpdateOf(values)
    const patched = await validated(() =>
      ConsoleAccessHolders.serialise(actor.tenantId, (tx) => patchRole(tx, actor, request, resourceKey, body)).catch(
        renameConflict,
      ),
    )
    if (!patched?.updated) throw ConsoleRestore.staleWrite()
    return {
      before: patched.current,
      after: patched.updated,
      details: { applicability: patched.updated.applicability, assignmentsKept: true },
    }
  },
  publish: (tenantId) => publish(tenantId, "roles"),
}

const DEPARTMENT_FIELDS = [
  "name",
  "code",
  "costCentre",
  "glAccount",
  "parentDepartmentId",
  "budgetOwnerUserId",
  "externalSource",
  "externalId",
  "status",
] as const

const departments: ConsoleRestore.Target = {
  resource: "departments",
  authorize: (request) => requireAnyPermission(request, ["manage_departments"]),
  fields: DEPARTMENT_FIELDS,
  secretFields: [],
  recreate: false,
  current: async (tenantId, resourceKey) => {
    const id = ConsoleRestore.key(resourceKey)
    await ConsoleRestore.lockRows(departmentTable, and(eq(departmentTable.id, id), eq(departmentTable.tenantId, tenantId)))
    return getDepartmentById(tenantId, id)
  },
  apply: async ({ actor, resourceKey, values, current }) => {
    const update = ConsoleRestore.parse(Department.Update.strict(), ConsoleRestore.pickDefined(values, DEPARTMENT_FIELDS))
    const after = await validated(() => updateDepartment(actor.tenantId, resourceKey, update))
    return { before: current, after }
  },
  publish: noPublish,
}

const IDP_RULE_FIELDS = ["departmentId", "idpGroupId", "priority", "enabled"] as const

async function recreateIdpRule(tenantId: string, id: string, values: Values) {
  const input = ConsoleRestore.parse(DepartmentIdpRules.Create, ConsoleRestore.pickDefined(values, IDP_RULE_FIELDS))
  try {
    return await validated(() => createIdpRule(tenantId, input, id))
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw conflict("Another rule now maps this identity provider group, so the deleted rule cannot be recreated")
    }
    throw error
  }
}

const departmentIdpRules: ConsoleRestore.Target = {
  resource: "department-idp-rules",
  authorize: async (request) => {
    const auth = await requireAnyPermission(request, ["manage_departments"])
    await requireIdentityProviderLicence()
    return auth
  },
  fields: IDP_RULE_FIELDS,
  secretFields: [],
  recreate: true,
  current: async (tenantId, resourceKey) => {
    const id = ConsoleRestore.key(resourceKey)
    await ConsoleRestore.lockRows(
      departmentIdpRuleTable,
      and(eq(departmentIdpRuleTable.id, id), eq(departmentIdpRuleTable.tenantId, tenantId)),
    )
    return getIdpRule(tenantId, id)
  },
  apply: async ({ actor, resourceKey, values, current }) => {
    if (current === null) return { before: null, after: await recreateIdpRule(actor.tenantId, resourceKey, values) }
    const change = ConsoleRestore.parse(DepartmentIdpRules.Update, ConsoleRestore.pickDefined(values, ["priority", "enabled"]))
    const after = await updateIdpRule(actor.tenantId, resourceKey, change)
    if (!after) throw ConsoleRestore.staleWrite()
    return { before: current, after }
  },
  publish: noPublish,
}

const TOKEN_LIMIT_FIELDS = [
  "name",
  "target",
  "roleId",
  "departmentId",
  "period",
  "limitType",
  "maxTokens",
  "maxCostMicroCents",
  "startsAt",
  "endsAt",
  "enabled",
] as const

type TokenLimitRow = typeof tokenLimitTable.$inferSelect

function uniqueLimitName<T>(write: () => Promise<T>): Promise<T> {
  return withUniqueLimitName(write).catch((error: unknown) => {
    if (error instanceof ApiError && error.status === 409) throw conflict(error.message)
    throw error
  })
}

async function writeTokenLimit(tenantId: string, id: string, values: Values, existing: TokenLimitRow | null) {
  const picked = ConsoleRestore.pickDefined(values, TOKEN_LIMIT_FIELDS)
  const body = existing
    ? ConsoleRestore.parse(UpdateTokenLimitBody, picked)
    : ConsoleRestore.parse(CreateTokenLimitBody, picked)
  const limit = await validated(async () => {
    const normalised = normaliseTokenLimit(body, existing)
    await assertTokenLimitTargetsExist(tenantId, normalised)
    return normalised
  })
  const [written] = await uniqueLimitName(() =>
    existing
      ? db()
          .update(tokenLimitTable)
          .set(limit)
          .where(and(eq(tokenLimitTable.id, id), eq(tokenLimitTable.tenantId, tenantId)))
          .returning()
      : db()
          .insert(tokenLimitTable)
          .values({ id, tenantId, ...limit })
          .returning(),
  )
  if (!written) throw ConsoleRestore.staleWrite()
  return written
}

async function tokenLimitRow(tenantId: string, id: string): Promise<TokenLimitRow | null> {
  const [row] = await db()
    .select()
    .from(tokenLimitTable)
    .where(and(eq(tokenLimitTable.id, id), eq(tokenLimitTable.tenantId, tenantId)))
    .limit(1)
  return row ?? null
}

const tokenLimits: ConsoleRestore.Target = {
  resource: "token_limit",
  authorize: ConsoleRestore.permission("manage_usage"),
  fields: TOKEN_LIMIT_FIELDS,
  secretFields: [],
  recreate: true,
  current: async (tenantId, resourceKey) => {
    const id = ConsoleRestore.key(resourceKey)
    await ConsoleRestore.lockRows(tokenLimitTable, and(eq(tokenLimitTable.id, id), eq(tokenLimitTable.tenantId, tenantId)))
    return tokenLimitRow(tenantId, id)
  },
  apply: async ({ actor, resourceKey, values }) => {
    const existing = await tokenLimitRow(actor.tenantId, resourceKey)
    const after = await writeTokenLimit(actor.tenantId, resourceKey, values, existing)
    return { before: existing, after }
  },
  publish: (tenantId) => publish(tenantId, "token-limits"),
}

const BUDGET_FIELDS = ["requestLimit", "tokenLimit", "estimatedCostLimitMicroCents", "hardLimitEnabled", "enabled"] as const

const Limit = z.number().int().positive().nullable()

const BudgetRestore = z
  .strictObject({
    requestLimit: Limit,
    tokenLimit: Limit,
    estimatedCostLimitMicroCents: Limit,
    hardLimitEnabled: z.boolean(),
    enabled: z.boolean(),
  })
  .partial()

function budgetScope(policy: GatewayBudgetPolicyAdminEntry): GatewayBudgetPolicyScope {
  if (policy.scopeType === "integration_key") {
    return { scopeType: "integration_key", integrationAccessKeyId: policy.integrationAccessKeyId ?? "" }
  }
  if (policy.scopeType === "user") return { scopeType: "user", userId: policy.userId ?? "" }
  if (policy.scopeType === "role") return { scopeType: "role", roleId: policy.roleId ?? "" }
  if (policy.scopeType === "department") return { scopeType: "department", departmentId: policy.departmentId ?? "" }
  return { scopeType: "tenant" }
}

async function budgetPolicy(tenantId: string, id: string): Promise<GatewayBudgetPolicyAdminEntry | null> {
  const result = await listGatewayBudgetPoliciesForAdmin({ tenantId, policyId: id })
  if (!result.ok) throw gatewayStoreRefusal(result.reasonCode)
  return result.policies[0] ?? null
}

const gatewayBudgetPolicies: ConsoleRestore.Target = {
  resource: "gateway-budget-policies",
  authorize: ConsoleRestore.permission("manage_usage"),
  fields: BUDGET_FIELDS,
  secretFields: [],
  recreate: false,
  current: async (tenantId, resourceKey) => {
    const id = ConsoleRestore.key(resourceKey)
    await ConsoleRestore.lockRows(
      gatewayBudgetPolicyTable,
      and(eq(gatewayBudgetPolicyTable.id, id), eq(gatewayBudgetPolicyTable.tenantId, tenantId)),
    )
    return budgetPolicy(tenantId, id)
  },
  apply: async ({ actor, resourceKey, values }) => {
    const existing = await budgetPolicy(actor.tenantId, resourceKey)
    if (!existing) throw ConsoleRestore.staleWrite()
    const limits = { ...existing, ...ConsoleRestore.parse(BudgetRestore, ConsoleRestore.pickDefined(values, BUDGET_FIELDS)) }
    const result = await upsertGatewayBudgetPolicy({
      tenantId: actor.tenantId,
      scope: budgetScope(existing),
      periodType: existing.periodType,
      provider: existing.provider,
      model: existing.model,
      requestLimit: limits.requestLimit,
      tokenLimit: limits.tokenLimit,
      estimatedCostLimitMicroCents: limits.estimatedCostLimitMicroCents,
      hardLimitEnabled: limits.hardLimitEnabled,
      enabled: limits.enabled,
    })
    if (!result.ok) throw restoreRefusal(gatewayStoreRefusal(result.reasonCode))
    if (result.policy.id !== resourceKey) throw ConsoleRestore.staleWrite()
    return { before: existing, after: result.policy }
  },
  publish: noPublish,
}

const ALLOWLIST_FIELDS = ["isAllowed", "enabled"] as const

const AllowlistRestore = z.strictObject({ isAllowed: z.boolean(), enabled: z.boolean() }).partial()

async function allowlistEntry(tenantId: string, id: string) {
  const result = await getGatewayMcpToolAllowlistEntryForAdmin({ tenantId, entryId: id })
  if (result.ok) return result.entry
  if (result.reasonCode === "not_found" || result.reasonCode === "invalid_entry_id") return null
  throw gatewayStoreRefusal(result.reasonCode)
}

async function allowlistKeyId(tenantId: string, id: string): Promise<string | null> {
  const [row] = await db()
    .select({ integrationAccessKeyId: gatewayMcpToolAllowlistTable.integrationAccessKeyId })
    .from(gatewayMcpToolAllowlistTable)
    .where(and(eq(gatewayMcpToolAllowlistTable.id, id), eq(gatewayMcpToolAllowlistTable.tenantId, tenantId)))
    .limit(1)
  return row?.integrationAccessKeyId ?? null
}

const gatewayMcpToolAllowlists: ConsoleRestore.Target = {
  resource: "gateway-mcp-tool-allowlists",
  authorize: ConsoleRestore.permission("manage_ai"),
  fields: ALLOWLIST_FIELDS,
  secretFields: [],
  recreate: false,
  current: async (tenantId, resourceKey) => {
    const id = ConsoleRestore.key(resourceKey)
    await ConsoleRestore.lockRows(
      gatewayMcpToolAllowlistTable,
      and(eq(gatewayMcpToolAllowlistTable.id, id), eq(gatewayMcpToolAllowlistTable.tenantId, tenantId)),
    )
    return allowlistEntry(tenantId, id)
  },
  apply: async ({ actor, resourceKey, values }) => {
    const existing = await allowlistEntry(actor.tenantId, resourceKey)
    const keyId = await allowlistKeyId(actor.tenantId, resourceKey)
    if (!existing || !keyId) throw ConsoleRestore.staleWrite()
    const change = ConsoleRestore.parse(AllowlistRestore, ConsoleRestore.pickDefined(values, ALLOWLIST_FIELDS))
    const result = await upsertGatewayMcpToolAllowlistEntry({
      tenantId: actor.tenantId,
      integrationAccessKeyId: keyId,
      capabilityKind: existing.capabilityKind,
      capabilityName: existing.capabilityNameNormalised,
      isAllowed: change.isAllowed ?? existing.isAllowed,
      enabled: change.enabled ?? existing.enabled,
    })
    if (!result.ok) throw restoreRefusal(gatewayStoreRefusal(result.reasonCode))
    if (result.entry.id !== resourceKey) throw ConsoleRestore.staleWrite()
    return { before: existing, after: result.entry }
  },
  publish: noPublish,
}

const SANDBOX_FIELDS = ["scope", "scopeId", "mode", "allowNetwork", "allowHosts", "allowPaths", "reason"] as const

const SANDBOX_TAKEN = "A sandbox policy already exists for this scope and target"

function sandboxWrite<T>(write: () => Promise<T>): Promise<T> {
  return write().catch((error: unknown) => {
    if (isUniqueViolation(error)) throw conflict(SANDBOX_TAKEN)
    throw error
  })
}

async function sandboxRow(tenantId: string, id: string) {
  const [row] = await db()
    .select()
    .from(sandboxPolicyTable)
    .where(and(eq(sandboxPolicyTable.id, id), eq(sandboxPolicyTable.tenantId, tenantId)))
    .limit(1)
  return row ?? null
}

const sandboxPolicies: ConsoleRestore.Target = {
  resource: "sandbox-policies",
  authorize: ConsoleRestore.permission("manage_security"),
  fields: SANDBOX_FIELDS,
  secretFields: [],
  recreate: true,
  current: async (tenantId, resourceKey) => {
    const id = ConsoleRestore.key(resourceKey)
    await ConsoleRestore.lockRows(sandboxPolicyTable, and(eq(sandboxPolicyTable.id, id), eq(sandboxPolicyTable.tenantId, tenantId)))
    return sandboxRow(tenantId, id)
  },
  apply: async ({ actor, resourceKey, values, current }) => {
    const picked = Object.fromEntries(
      Object.entries(ConsoleRestore.pickDefined(values, SANDBOX_FIELDS)).filter(
        ([field, value]) => field !== "reason" || value !== null,
      ),
    )
    if (current === null) {
      const body = ConsoleRestore.parse(createSandboxPolicySchema, picked)
      const createdBy = await resolveActorUserId(actor)
      const [created] = await sandboxWrite(() =>
        db()
          .insert(sandboxPolicyTable)
          .values({
            id: resourceKey,
            tenantId: actor.tenantId,
            scope: body.scope,
            scopeId: body.scopeId,
            mode: body.mode,
            allowNetwork: body.allowNetwork,
            allowHosts: body.allowHosts,
            allowPaths: body.allowPaths,
            reason: body.reason ?? null,
            createdBy,
            createdByEmail: actor.email || null,
          })
          .returning(),
      )
      if (!created) throw ConsoleRestore.staleWrite()
      return { before: null, after: created }
    }
    const body = ConsoleRestore.parse(updateSandboxPolicySchema, picked)
    const [updated] = await sandboxWrite(() =>
      db()
        .update(sandboxPolicyTable)
        .set(body)
        .where(and(eq(sandboxPolicyTable.id, resourceKey), eq(sandboxPolicyTable.tenantId, actor.tenantId)))
        .returning(),
    )
    if (!updated) throw ConsoleRestore.staleWrite()
    return { before: current, after: updated }
  },
  publish: (tenantId) => publish(tenantId, "sandbox_policy"),
}

function destinationPolicyOf(view: Awaited<ReturnType<typeof readAuditDestinations>>): AuditRecording.DestinationPolicy {
  return {
    default: view.default,
    overrides: [...view.overrides]
      .map((override) => ({ groupId: override.groupId.toLowerCase(), destination: override.destination }))
      .sort((left, right) => left.groupId.localeCompare(right.groupId)),
  }
}

const auditDestinations: ConsoleRestore.Target = {
  resource: "audit_destination",
  authorize: async (request) => {
    const auth = await requireRole(request, "manage_security")
    if (auth.session) validateCsrf(request, auth.session)
    await requireLicenseFeature(auth.tenantId, "auditExport")
    return auth
  },
  fields: ["default", "overrides"],
  secretFields: [],
  recreate: false,
  current: async (tenantId) => {
    await ConsoleRestore.lockRows(tenantTable, eq(tenantTable.id, tenantId))
    return destinationPolicyOf(await readAuditDestinations(tenantId))
  },
  apply: async ({ actor, values, current }) => {
    const base = isRecord(current) ? current : {}
    const policy = ConsoleRestore.parse(AuditRecording.DestinationPolicy, {
      default: values.default ?? base.default,
      overrides: values.overrides ?? base.overrides,
    })
    const change = await validated(async () =>
      replaceAuditDestinations(actor.tenantId, policy, await resolveActorUserId(actor)),
    )
    return { before: change.before, after: change.after }
  },
  publish: (tenantId) => publish(tenantId, "audit-destination"),
}

export const accessRestoreTargets: readonly ConsoleRestore.Target[] = [
  roles,
  departments,
  departmentIdpRules,
  tokenLimits,
  gatewayBudgetPolicies,
  gatewayMcpToolAllowlists,
  sandboxPolicies,
  auditDestinations,
]
