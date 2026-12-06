import { mock } from "bun:test"
import { ApiError, validationError } from "@vindcom/platform-core/http/api-error"
import type {
  HiveMindAbacPolicyApi,
  HiveMindAbacPolicyChange,
  HiveMindHostOperator,
} from "@vindcom/platform-core/enterprise-contracts/hivemind-console"
import * as actualAudit from "#lib/server/audit.ts"
import * as actualAuth from "#lib/server/auth.ts"
import * as actualLoader from "#lib/server/enterprise-loader.ts"

export const HOME_TENANT = "a0000000-0000-4000-8000-000000000001"
export const FOREIGN_TENANT = "f0000000-0000-4000-8000-0000000000ff"
export const ADMIN_USER = "b0000000-0000-4000-8000-000000000001"
export const POLICY_ID = "11111111-1111-4111-8111-111111111111"
export const FOREIGN_POLICY_ID = "99999999-9999-4999-8999-999999999999"

export type AbacPolicyRouteState = {
  authenticated: boolean
  operatorAllowed: boolean
  editionInstalled: boolean
  createReplaces: boolean
  moduleLoads: number
  audits: Array<{ status: number; options: Record<string, unknown> }>
  calls: Array<{ method: keyof HiveMindAbacPolicyApi; operator: HiveMindHostOperator; args: unknown[] }>
}

export const routeState: AbacPolicyRouteState = {
  authenticated: true,
  operatorAllowed: true,
  editionInstalled: true,
  createReplaces: false,
  moduleLoads: 0,
  audits: [],
  calls: [],
}

export function resetRouteState(): void {
  routeState.authenticated = true
  routeState.operatorAllowed = true
  routeState.editionInstalled = true
  routeState.createReplaces = false
  routeState.moduleLoads = 0
  routeState.audits = []
  routeState.calls = []
}

export function policyChange(status: HiveMindAbacPolicyChange["status"] = "active"): HiveMindAbacPolicyChange {
  return {
    id: POLICY_ID,
    entityType: "abac_department",
    status,
    policyVersion: "pv-1",
    auditEventId: "22222222-2222-4222-8222-222222222222",
    revisionId: "33333333-3333-4333-8333-333333333333",
    metadata: { departmentKey: "finance" },
    warnings: [],
  }
}

function ownPolicy(operator: HiveMindHostOperator, policyId: string): void {
  if (!/^[0-9a-f-]{36}$/.test(policyId)) throw validationError("policyId", "Invalid UUID")
  if (policyId !== POLICY_ID || operator.tenantId !== HOME_TENANT) {
    throw new ApiError(404, "Policy not found", "abac_policy_not_found")
  }
}

function requireReason(body: unknown): void {
  const reason = (body as { reason?: unknown }).reason
  if (typeof reason !== "string" || reason.length === 0) throw validationError("reason", "Required")
}

function record(method: keyof HiveMindAbacPolicyApi, operator: HiveMindHostOperator, args: unknown[]): void {
  routeState.calls.push({ method, operator, args })
}

const fakePolicies: HiveMindAbacPolicyApi = {
  find: async (operator, query) => {
    record("find", operator, [query])
    const repeated = Object.entries(query as Record<string, unknown>).find(([, value]) => Array.isArray(value))
    if (repeated) throw validationError(repeated[0], "Expected a single value")
    const entityType = (query as { entityType?: unknown }).entityType
    if (typeof entityType !== "string") throw validationError("entityType", "Required")
    return [{ id: POLICY_ID, entityType, status: "active", policyVersion: "pv-1" }]
  },
  get: async (operator, policyId) => {
    record("get", operator, [policyId])
    ownPolicy(operator, policyId)
    return { id: POLICY_ID, entityType: "abac_department", status: "active", policyVersion: "pv-1" }
  },
  create: async (operator, body) => {
    record("create", operator, [body])
    requireReason(body)
    return { created: !routeState.createReplaces, policy: policyChange() }
  },
  update: async (operator, policyId, body) => {
    record("update", operator, [policyId, body])
    ownPolicy(operator, policyId)
    requireReason(body)
    return policyChange()
  },
  suspend: async (operator, policyId, body) => {
    record("suspend", operator, [policyId, body])
    ownPolicy(operator, policyId)
    requireReason(body)
    return policyChange("suspended")
  },
  revoke: async (operator, policyId, body) => {
    record("revoke", operator, [policyId, body])
    ownPolicy(operator, policyId)
    requireReason(body)
    return policyChange("revoked")
  },
}

function authContext() {
  if (!routeState.authenticated) throw new ApiError(401, "Authentication required", "unauthorized")
  return { tenantId: HOME_TENANT, userId: ADMIN_USER, email: "admin@example.test", roles: ["admin"], session: null }
}

function editionRequired(): ApiError {
  return new ApiError(403, "This feature requires the Enterprise edition of Ellmgate.", "license_required")
}

export function installAbacPolicyRouteMocks(): void {
  mock.module("#lib/server/auth.ts", () => ({
    ...actualAuth,
    requireAuth: async () => authContext(),
    requireRole: async () => authContext(),
  }))
  mock.module("#lib/server/audit.ts", () => ({
    ...actualAudit,
    auditLog: async (_auth: unknown, _request: Request, status: number, options: Record<string, unknown>) => {
      routeState.audits.push({ status, options })
    },
  }))
  mock.module("#lib/server/enterprise-loader.ts", () => ({
    ...actualLoader,
    loadHiveMindConsoleServer: async () => {
      routeState.moduleLoads += 1
      if (!routeState.editionInstalled) throw editionRequired()
      return {
        requireOperator: async () => {
          const auth = authContext()
          if (!routeState.operatorAllowed) throw new ApiError(403, "Admin permission is required", "forbidden")
          return { tenantId: auth.tenantId, actorId: auth.userId, email: auth.email, auth }
        },
      }
    },
    loadHiveMindConsole: async () => {
      routeState.moduleLoads += 1
      if (!routeState.editionInstalled) throw editionRequired()
      return { api: { abacPolicies: fakePolicies } }
    },
  }))
}

export function jsonRequest(path: string, method: string, body?: unknown): Request {
  return new Request(`http://localhost${path}`, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

export type ErrorEnvelope = {
  error: { code: string; status: number; message: string; details?: { issues?: Array<{ path: string }> } }
}
