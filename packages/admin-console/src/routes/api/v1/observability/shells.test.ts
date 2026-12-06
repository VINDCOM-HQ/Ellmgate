import { beforeEach, describe, expect, it, mock } from "bun:test"
import { GLOBAL_ADMINISTRATOR_PERMISSIONS } from "#lib/built-in-roles.ts"
import { License } from "@vindcom/platform-core/schemas/license"
import type {
  ObservabilityConsoleModule,
  ObservabilityRouteContext,
  ObservabilityRouteHandler,
} from "@vindcom/platform-core/enterprise-contracts/observability-console"

import * as actualEnv from "#runtime-env"
mock.module("#runtime-env", () => ({ ...actualEnv, env: () => ({}) }))

import { ApiError } from "#lib/server/api-utils.ts"
import { EnterpriseEditionRequired } from "#lib/server/enterprise/errors.ts"

const TENANT = "a0000000-0000-1000-8000-000000000001"

type AuthOutcome = "allowed" | "unauthenticated"
type EditionState = "present" | "absent" | "broken"

let authOutcome: AuthOutcome = "allowed"
let features: License.Features = License.DEFAULT_FEATURES.enterprise
let edition: EditionState = "present"
const handled: string[] = []
const authorizations: string[] = []

function authorize(label: string) {
  authorizations.push(label)
  if (authOutcome === "unauthenticated") throw new ApiError(401, "Unauthorized")
  return { tenantId: TENANT, userId: "u-1", email: "admin@example.com", roles: ["admin"], session: null }
}

mock.module("#lib/server/auth.ts", () => ({
  requireAuth: async () => authorize("auth"),
  requireRole: async (_request: Request, role: string) => authorize(`role:${role}`),
}))

import * as actualDepartmentAuth from "#lib/server/department-auth.ts"
mock.module("#lib/server/department-auth.ts", () => ({
  ...actualDepartmentAuth,
  requirePermission: async (_request: Request, permission: string) => authorize(`perm:${permission}`),
  requireAnyPermission: async (_request: Request, permissions: readonly string[]) =>
    authorize(`any:${[...permissions].join(",")}`),
  getMergedPermissionFlags: async () => ({ ...GLOBAL_ADMINISTRATOR_PERMISSIONS }),
}))

mock.module("#lib/server/license-features.ts", () => ({
  getEffectiveLicenseContext: async () => ({ features }),
  getFeatureAccess: (ctx: { features: License.Features }, feature: License.FeatureFlagKey) =>
    License.hasFeature(ctx.features, feature) ? "available" : "locked",
  requireLicenseFeature: async (_tenantId: string, feature: License.FeatureFlagKey) => {
    if (!License.hasFeature(features, feature)) throw new ApiError(403, "This feature requires an Enterprise license.")
    return { features }
  },
}))

mock.module("#lib/server/audit.ts", () => ({ auditLog: async () => undefined }))

function handler(name: string): ObservabilityRouteHandler {
  return async (context: ObservabilityRouteContext) => {
    handled.push(`${name}:${context.tenantId}`)
    return Response.json({ data: name })
  }
}

const fakeModule: ObservabilityConsoleModule = {
  sessions: {
    list: handler("sessions.list"),
    detail: handler("sessions.detail"),
    messages: handler("sessions.messages"),
    assistantActivity: async () => [],
  },
  traces: { detail: handler("traces.detail") },
  metrics: { query: handler("metrics.query") },
  alerts: {
    rules: {
      list: handler("alerts.rules.list"),
      create: handler("alerts.rules.create"),
      detail: handler("alerts.rules.detail"),
      update: handler("alerts.rules.update"),
      remove: handler("alerts.rules.remove"),
    },
    events: { list: handler("alerts.events.list"), resolve: handler("alerts.events.resolve") },
    evaluate: handler("alerts.evaluate"),
  },
  explore: {
    search: handler("explore.search"),
    query: async () => ({
      query: "",
      from: "",
      days: 7,
      sessions: [],
      traces: [],
      logs: [],
      audit: [],
      users: [],
      usage: [],
    }),
  },
  logs: { query: handler("logs.query") },
  retentionPolicy: { get: handler("retentionPolicy.get"), save: handler("retentionPolicy.save") },
  backgroundJobs: { start: () => undefined, stop: () => undefined },
}

const actualLoader = await import("#lib/server/enterprise/loaders/observability-console.ts")
mock.module("#lib/server/enterprise/loaders/observability-console.ts", () => ({
  ...actualLoader,
  requireObservabilityConsole: actualLoader.requiredObservabilityConsole(async () => {
    if (edition === "absent") {
      throw new EnterpriseEditionRequired({
        cause: Object.assign(new Error("Cannot find module"), {
          code: "ERR_MODULE_NOT_FOUND",
          specifier: actualLoader.OBSERVABILITY_CONSOLE_SPECIFIER,
        }),
      })
    }
    if (edition === "broken") throw new EnterpriseEditionRequired({ cause: new SyntaxError("Unexpected token") })
    return fakeModule
  }),
}))

type RouteCase = {
  readonly route: string
  readonly method: string
  readonly invoke: (event: never) => Promise<Response>
  readonly handler: string
  readonly feature: License.FeatureFlagKey
  readonly authorization: string
  readonly params?: Record<string, string>
}

const VIEW = "any:view_observability_dashboards,view_operational_logs"
const MANAGE = "perm:manage_observability_dashboards"
const SESSIONS = "any:view_observability_dashboards,view_all_usage,view_department_usage"

const alerts = await import("./alerts/+server")
const alertEvaluate = await import("./alert-evaluations/+server")
const alertEvent = await import("./alert-events/[id]/+server")
const alertRule = await import("./alerts/[id]/+server")
const explore = await import("./explorations/+server")
const logs = await import("./logs/+server")
const metrics = await import("./metrics/+server")
const retention = await import("./retention/+server")
const sessions = await import("./sessions/+server")
const session = await import("./sessions/[sessionId]/+server")
const sessionMessages = await import("./sessions/[sessionId]/messages/+server")
const trace = await import("./traces/[traceId]/+server")

const ID = "b0000000-0000-4000-8000-000000000001"

const CASES: readonly RouteCase[] = [
  {
    route: "alerts",
    method: "GET",
    invoke: alerts.GET,
    handler: "alerts.rules.list",
    feature: "observabilityAlerts",
    authorization: VIEW,
  },
  {
    route: "alerts",
    method: "POST",
    invoke: alerts.POST,
    handler: "alerts.rules.create",
    feature: "observabilityAlerts",
    authorization: MANAGE,
  },
  {
    route: "alert-evaluations",
    method: "POST",
    invoke: alertEvaluate.POST,
    handler: "alerts.evaluate",
    feature: "observabilityAlerts",
    authorization: MANAGE,
  },
  {
    route: "alert-events/[id]",
    method: "PATCH",
    invoke: alertEvent.PATCH,
    handler: "alerts.events.resolve",
    feature: "observabilityAlerts",
    authorization: MANAGE,
    params: { id: ID },
  },
  {
    route: "alerts/[id]",
    method: "GET",
    invoke: alertRule.GET,
    handler: "alerts.rules.detail",
    feature: "observabilityAlerts",
    authorization: MANAGE,
    params: { id: ID },
  },
  {
    route: "alerts/[id]",
    method: "PATCH",
    invoke: alertRule.PATCH,
    handler: "alerts.rules.update",
    feature: "observabilityAlerts",
    authorization: MANAGE,
    params: { id: ID },
  },
  {
    route: "alerts/[id]",
    method: "DELETE",
    invoke: alertRule.DELETE,
    handler: "alerts.rules.remove",
    feature: "observabilityAlerts",
    authorization: MANAGE,
    params: { id: ID },
  },
  {
    route: "explorations",
    method: "GET",
    invoke: explore.GET,
    handler: "explore.search",
    feature: "observabilityExplore",
    authorization: VIEW,
  },
  {
    route: "logs",
    method: "GET",
    invoke: logs.GET,
    handler: "logs.query",
    feature: "observabilityLogs",
    authorization: "perm:view_operational_logs",
  },
  {
    route: "metrics",
    method: "GET",
    invoke: metrics.GET,
    handler: "metrics.query",
    feature: "siemExport",
    authorization: VIEW,
  },
  {
    route: "retention",
    method: "GET",
    invoke: retention.GET,
    handler: "retentionPolicy.get",
    feature: "siemExport",
    authorization: "role:manage_platform,view_configuration",
  },
  {
    route: "retention",
    method: "PATCH",
    invoke: retention.PATCH,
    handler: "retentionPolicy.save",
    feature: "siemExport",
    authorization: "role:manage_platform",
  },
  {
    route: "sessions",
    method: "GET",
    invoke: sessions.GET,
    handler: "sessions.list",
    feature: "sessionObservability",
    authorization: SESSIONS,
  },
  {
    route: "sessions/[sessionId]",
    method: "GET",
    invoke: session.GET,
    handler: "sessions.detail",
    feature: "sessionObservability",
    authorization: SESSIONS,
    params: { sessionId: "s-1" },
  },
  {
    route: "sessions/[sessionId]/messages",
    method: "GET",
    invoke: sessionMessages.GET,
    handler: "sessions.messages",
    feature: "sessionObservability",
    authorization: "perm:view_observability_content",
    params: { sessionId: "s-1" },
  },
  {
    route: "traces/[traceId]",
    method: "GET",
    invoke: trace.GET,
    handler: "traces.detail",
    feature: "siemExport",
    authorization: VIEW,
    params: { traceId: "t-1" },
  },
]

function callRoute(entry: RouteCase): Promise<Response> {
  const url = `http://localhost/api/v1/observability/${entry.route}`
  return entry.invoke({
    request: new Request(url, { method: entry.method }),
    url: new URL(url),
    params: entry.params ?? {},
  } as never)
}

const LINKED_FEATURES: Partial<Record<License.FeatureFlagKey, readonly License.FeatureFlagKey[]>> = {
  siemExport: ["siemExport", "auditExport"],
}

function withoutFeature(feature: License.FeatureFlagKey): License.Features {
  const disabled = LINKED_FEATURES[feature] ?? [feature]
  return { ...License.DEFAULT_FEATURES.enterprise, ...Object.fromEntries(disabled.map((key) => [key, false])) }
}

beforeEach(() => {
  authOutcome = "allowed"
  features = License.DEFAULT_FEATURES.enterprise
  edition = "present"
  handled.length = 0
  authorizations.length = 0
})

describe("observability API route shells", () => {
  it.each(CASES.map((entry) => [`${entry.method} ${entry.route}`, entry] as const))(
    "%s delegates to the Enterprise module with the original permission",
    async (_label, entry) => {
      const response = await callRoute(entry)
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({ data: entry.handler })
      expect(handled).toEqual([`${entry.handler}:${TENANT}`])
      expect(authorizations).toEqual([entry.authorization])
    },
  )

  it.each(CASES.map((entry) => [`${entry.method} ${entry.route}`, entry] as const))(
    "%s answers 401 before anything else when unauthenticated",
    async (_label, entry) => {
      authOutcome = "unauthenticated"
      const response = await callRoute(entry)
      expect(response.status).toBe(401)
      expect(handled).toEqual([])
    },
  )

  it.each(CASES.map((entry) => [`${entry.method} ${entry.route}`, entry] as const))(
    "%s answers the licence 403 when its feature is not licensed",
    async (_label, entry) => {
      features = withoutFeature(entry.feature)
      const response = await callRoute(entry)
      expect(response.status).toBe(403)
      expect((await response.json()).error.code).not.toBe("license_required")
      expect(handled).toEqual([])
    },
  )

  it.each(CASES.map((entry) => [`${entry.method} ${entry.route}`, entry] as const))(
    "%s answers 403 license_required when the Enterprise module is absent",
    async (_label, entry) => {
      edition = "absent"
      const response = await callRoute(entry)
      expect(response.status).toBe(403)
      expect((await response.json()).error.code).toBe("license_required")
    },
  )

  it.each(CASES.map((entry) => [`${entry.method} ${entry.route}`, entry] as const))(
    "%s answers 503 when the Enterprise module is installed but broken",
    async (_label, entry) => {
      edition = "broken"
      const response = await callRoute(entry)
      expect(response.status).toBe(503)
    },
  )
})
