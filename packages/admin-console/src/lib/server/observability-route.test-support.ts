import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "@vindcom/platform-core/http/api-error"
import type {
  ObservabilityConsoleModule,
  ObservabilityRouteContext,
  ObservabilityRouteHandler,
} from "@vindcom/platform-core/enterprise-contracts/observability-console"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"
import {
  FOREIGN_TENANT_ID,
  HOME_TENANT_ID,
  adminPrincipal,
  createAccessSimulator,
  principal,
  routeEvent,
} from "#lib/server/route-access.test-fixture.ts"
import * as actualAuth from "#lib/server/auth.ts"
import * as actualAudit from "#lib/server/audit.ts"
import * as actualDepartmentAuth from "#lib/server/department-auth.ts"
import * as actualLicenseFeatures from "#lib/server/license-features.ts"
import * as actualLoader from "#lib/server/enterprise/loaders/observability-console.ts"

type RouteHandler = (event: never) => Response | Promise<Response>

export type ObservabilityAccessRule =
  | { readonly kind: "admin" }
  | { readonly kind: "permission"; readonly permission: string }
  | { readonly kind: "anyPermission"; readonly permissions: readonly string[] }

export interface ObservabilityGateCase {
  readonly method: "GET" | "POST" | "PATCH" | "DELETE"
  readonly handler: string
  readonly access: ObservabilityAccessRule
  readonly licenceFeature: string
}

export interface ObservabilityRouteSpec {
  readonly route: Readonly<Record<string, unknown>>
  readonly path: string
  readonly params?: Readonly<Record<string, string>>
  readonly malformedParams?: Readonly<Record<string, string>>
  readonly cases: readonly ObservabilityGateCase[]
}

interface HandlerCall {
  readonly handler: string
  readonly context: ObservabilityRouteContext
}

const access = createAccessSimulator()
const handlerCalls: HandlerCall[] = []
const licenceChecks: Array<{ tenantId: string; feature: string }> = []
const state: { unlicensed: string | null; handlerFailure: ApiError | null } = {
  unlicensed: null,
  handlerFailure: null,
}

function recordingHandler(name: string): ObservabilityRouteHandler {
  return async (context) => {
    handlerCalls.push({ handler: name, context })
    if (state.handlerFailure) throw state.handlerFailure
    return Response.json({ data: { handler: name } })
  }
}

function fakeObservabilityModule(): ObservabilityConsoleModule {
  return {
    sessions: {
      list: recordingHandler("sessions.list"),
      detail: recordingHandler("sessions.detail"),
      messages: recordingHandler("sessions.messages"),
      assistantActivity: async () => [],
    },
    traces: { detail: recordingHandler("traces.detail") },
    metrics: { query: recordingHandler("metrics.query") },
    alerts: {
      rules: {
        list: recordingHandler("alerts.rules.list"),
        create: recordingHandler("alerts.rules.create"),
        detail: recordingHandler("alerts.rules.detail"),
        update: recordingHandler("alerts.rules.update"),
        remove: recordingHandler("alerts.rules.remove"),
      },
      events: {
        list: recordingHandler("alerts.events.list"),
        resolve: recordingHandler("alerts.events.resolve"),
      },
      evaluate: recordingHandler("alerts.evaluate"),
    },
    explore: {
      search: recordingHandler("explore.search"),
      query: async () => {
        throw new ApiError(500, "not used by the route")
      },
    },
    logs: { query: recordingHandler("logs.query") },
    retentionPolicy: {
      get: recordingHandler("retentionPolicy.get"),
      save: recordingHandler("retentionPolicy.save"),
    },
    backgroundJobs: { start: () => undefined, stop: () => undefined },
  } as ObservabilityConsoleModule
}

export function installObservabilityRouteMocks(): void {
  mock.module("#lib/server/auth.ts", () => ({
    ...actualAuth,
    requireAuth: access.requireAuth,
    requireRole: access.requireRole,
  }))
  mock.module("#lib/server/department-auth.ts", () => ({
    ...actualDepartmentAuth,
    requirePermission: access.requirePermission,
    requireAnyPermission: access.requireAnyPermission,
    getMergedPermissionFlags: access.getMergedPermissionFlags,
  }))
  mock.module("#lib/server/license-features.ts", () => ({
    ...actualLicenseFeatures,
    requireLicenseFeature: async (tenantId: string, feature: string) => {
      licenceChecks.push({ tenantId, feature })
      if (state.unlicensed === feature) throw new ApiError(403, "Enterprise licence required", "license_required")
      return {}
    },
  }))
  mock.module("#lib/server/audit.ts", () => ({ ...actualAudit, auditLog: async () => undefined }))
  mock.module("#lib/server/enterprise/loaders/observability-console.ts", () => ({
    ...actualLoader,
    requireObservabilityConsole: async () => fakeObservabilityModule(),
  }))
}

function handlerOf(route: Readonly<Record<string, unknown>>, method: string): RouteHandler {
  const candidate = route[method]
  if (typeof candidate !== "function") throw new Error(`The route does not export ${method}`)
  return candidate as RouteHandler
}

function grantingPrincipal(rule: ObservabilityAccessRule) {
  if (rule.kind === "admin") return adminPrincipal()
  if (rule.kind === "permission") return principal({ flags: { [rule.permission]: true } })
  return principal({ flags: { [rule.permissions[0] ?? "admin"]: true } })
}

function foreignTenantUrl(path: string): string {
  const url = new URL(`http://localhost${path}`)
  url.searchParams.set("tenantId", FOREIGN_TENANT_ID)
  return url.toString()
}

function invoke(
  spec: ObservabilityRouteSpec,
  gate: ObservabilityGateCase,
  params: Readonly<Record<string, string>> = spec.params ?? {},
): Promise<Response> {
  const hasBody = gate.method === "POST" || gate.method === "PATCH"
  const init: RequestInit = hasBody
    ? {
        method: gate.method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ tenantId: FOREIGN_TENANT_ID }),
      }
    : { method: gate.method }
  return Promise.resolve(handlerOf(spec.route, gate.method)(routeEvent(foreignTenantUrl(spec.path), init, params)))
}

function describeGate(spec: ObservabilityRouteSpec, gate: ObservabilityGateCase): void {
  describe(`${gate.method} ${spec.path}`, () => {
    beforeEach(() => {
      handlerCalls.length = 0
      licenceChecks.length = 0
      state.unlicensed = null
      state.handlerFailure = null
      access.signIn(grantingPrincipal(gate.access))
    })

    it("answers 401 without a session and never reaches the Enterprise handler", async () => {
      access.signOut()
      expect((await invoke(spec, gate)).status).toBe(401)
      expect(handlerCalls).toEqual([])
      expect(licenceChecks).toEqual([])
    })

    it("answers 403 to a member without the required permission", async () => {
      access.signIn(principal({ flags: { view_own_usage: true } }))
      expect((await invoke(spec, gate)).status).toBe(403)
      expect(handlerCalls).toEqual([])
    })

    if (gate.access.kind === "anyPermission") {
      const permissions = gate.access.permissions
      it("admits each permission in the allowed set on its own", async () => {
        for (const permission of permissions) {
          access.signIn(principal({ flags: { [permission]: true } }))
          expect((await invoke(spec, gate)).status).toBe(200)
        }
      })
    }

    it("answers 403 license_required when the tenant lacks the licence feature", async () => {
      state.unlicensed = gate.licenceFeature
      const response = await invoke(spec, gate)
      expect(response.status).toBe(403)
      const body = (await response.json()) as { error?: { code?: string } }
      expect(body.error?.code).toBe("license_required")
      expect(handlerCalls).toEqual([])
    })

    if (gate.method !== "GET") {
      it("is guarded by the CSRF check for the unsafe method", () => {
        expect(requiresCsrfCheck(spec.path, gate.method)).toBe(true)
      })
    }

    it("scopes the licence check and the handler to the caller's tenant, ignoring a foreign tenant id", async () => {
      const response = await invoke(spec, gate)
      expect(response.status).toBe(200)
      expect(licenceChecks).toEqual([{ tenantId: HOME_TENANT_ID, feature: gate.licenceFeature }])
      expect(handlerCalls.map((call) => call.handler)).toEqual([gate.handler])
      const context = handlerCalls[0]?.context
      expect(context?.tenantId).toBe(HOME_TENANT_ID)
      expect(context?.userId).toBe(grantingPrincipal(gate.access).userId)
    })

    it("surfaces the handler's validation refusal as a 400 error envelope", async () => {
      state.handlerFailure = new ApiError(400, "Invalid request")
      const response = await invoke(spec, gate)
      expect(response.status).toBe(400)
      const body = (await response.json()) as { error?: { message?: string } }
      expect(body.error?.message).toBe("Invalid request")
    })

    if (spec.malformedParams) {
      const malformed = spec.malformedParams
      it("hands a malformed path id to the handler unchanged so the handler's own validation decides", async () => {
        state.handlerFailure = new ApiError(400, "Invalid id")
        expect((await invoke(spec, gate, malformed)).status).toBe(400)
        expect(handlerCalls[0]?.context.params).toEqual(malformed)
      })
    }
  })
}

export function describeObservabilityRoute(spec: ObservabilityRouteSpec): void {
  for (const gate of spec.cases) describeGate(spec, gate)
}
