import { beforeEach, describe, expect, it, mock } from "bun:test"
import { GLOBAL_ADMINISTRATOR_PERMISSIONS } from "#lib/built-in-roles.ts"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { isHttpError, isRedirect } from "@sveltejs/kit"
import { License } from "@vindcom/platform-core/schemas/license"
import { featureAccessMessage } from "@vindcom/platform-core/schemas/license-access"
import { licenseFeatureRequired } from "@vindcom/platform-core/http/license-refusal"
import { z } from "zod"
import {
  ENTERPRISE_DEEP_LINK_GATES,
  ENTERPRISE_NAV_GATES,
  GATE_TENANT,
  EXTENSION_ACTION,
  communityLicenceContext,
  navClaimingExtensions,
  type ApiGate,
} from "./enterprise-nav-gates.test-fixture.ts"

import * as actualAuth from "#lib/server/auth.ts"
import * as actualDepartmentAuth from "#lib/server/department-auth.ts"
import * as actualLicenseFeatures from "#lib/server/license-features.ts"
import * as actualGatewayTenant from "#lib/server/gateway-tenant.ts"
import * as actualDeviceCaller from "#lib/server/device-caller.ts"
import { ApiError } from "#lib/server/api-utils.ts"
import { enterpriseErrorView } from "#lib/enterprise-ui/error-view.ts"

const ROUTES_DIR = join(import.meta.dir, "..", "routes")

const community = communityLicenceContext()

const state: { anonymous: boolean; licenceChecks: string[] } = { anonymous: false, licenceChecks: [] }

function authorize() {
  if (state.anonymous) throw new ApiError(401, "Authentication required")
  return { tenantId: GATE_TENANT, userId: "user-1", email: "admin@example.test", roles: ["admin"], session: null }
}

async function requireCommunityFeature(_tenantId: string, feature: License.FeatureFlagKey) {
  state.licenceChecks.push(feature)
  const message = featureAccessMessage(actualLicenseFeatures.getFeatureAccess(community, feature))
  if (message) throw licenseFeatureRequired(message, feature)
  return community
}

mock.module("#lib/server/auth.ts", () => ({
  ...actualAuth,
  requireAuth: async () => authorize(),
  requireRole: async () => authorize(),
}))

mock.module("#lib/server/department-auth.ts", () => ({
  ...actualDepartmentAuth,
  requireAnyPermission: async () => authorize(),
  requirePermission: async () => authorize(),
  getMergedPermissionFlags: async () => ({ ...GLOBAL_ADMINISTRATOR_PERMISSIONS }),
}))

mock.module("#lib/server/license-features.ts", () => ({
  ...actualLicenseFeatures,
  getEffectiveLicenseContext: async () => {
    state.licenceChecks.push("context")
    return community
  },
  requireLicenseFeature: requireCommunityFeature,
  requireEnterpriseFeature: requireCommunityFeature,
}))

mock.module("#lib/server/gateway-tenant.ts", () => ({
  ...actualGatewayTenant,
  configuredDeploymentTenant: async () => ({ id: GATE_TENANT }),
}))

mock.module("#lib/server/enterprise/loaders/console-extensions.ts", () => ({
  loadConsoleExtensions: async () => navClaimingExtensions(),
  loadOptionalConsoleExtensions: async () => navClaimingExtensions(),
}))

mock.module("#lib/server/device-caller.ts", () => ({
  ...actualDeviceCaller,
  requireDeviceCaller: async () => ({
    kind: "continue",
    auth: authorize(),
    user: undefined,
    suspended: false,
    enrollment: { kind: "continue", activation: null, userKey: null, responseHeaders: {} },
  }),
}))

type MutatingApiGate = {
  readonly module: string
  readonly method: "POST" | "PATCH"
  readonly path: string
  readonly feature: License.FeatureFlagKey
  readonly body: unknown
}

const SHADOW_AI_REPORT = {
  schemaVersion: 2,
  catalogueVersion: "2026.11.1",
  inventory: "full",
  hostname: "gate-host",
  platform: "linux",
  scannedAt: "2026-10-26T00:00:00.000Z",
  sources: [],
  truncated: false,
  findings: [],
}

const MUTATING_API_GATES: readonly MutatingApiGate[] = [
  {
    module: "api/v1/audit-trail/verifications/+server.ts",
    method: "POST",
    path: "/api/v1/audit-trail/verifications",
    feature: "auditTrail",
    body: {},
  },
  {
    module: "api/v1/advisor-config/+server.ts",
    method: "PATCH",
    path: "/api/v1/advisor-config",
    feature: "advisor",
    body: { enabled: true },
  },
  {
    module: "api/v1/device/shadow-ai/+server.ts",
    method: "POST",
    path: "/api/v1/device/shadow-ai",
    feature: "shadowAi",
    body: SHADOW_AI_REPORT,
  },
]

const MOUNTED_PATHS: readonly string[] = [
  ...new Set(
    [
      ...ENTERPRISE_NAV_GATES.filter((gate) => gate.page.kind === "mount").map(
        (gate) => gate.href.split("?")[0] ?? gate.href,
      ),
      ...ENTERPRISE_DEEP_LINK_GATES.filter((gate) => gate.page.kind === "mount").map((gate) =>
        gate.route.replaceAll(/\[[^\]]+\]/g, "x"),
      ),
    ].sort(),
  ),
]

const ErrorBody = z.object({
  error: z.object({
    code: z.string(),
    details: z.object({ requirement: z.string(), feature: z.string() }).partial().optional(),
  }),
})

type Handler = (event: {
  readonly request: Request
  readonly url: URL
  readonly params: Readonly<Record<string, string>>
}) => unknown

function isHandler(value: unknown): value is Handler {
  return typeof value === "function"
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

async function callHandler(gate: Extract<ApiGate, { kind: "handler" }>): Promise<Response> {
  const imported: unknown = await import(pathToFileURL(join(ROUTES_DIR, gate.module)).href)
  const get = isRecord(imported) ? imported.GET : undefined
  if (!isHandler(get)) throw new Error(`${gate.module} has no GET handler`)
  const url = new URL(gate.path, "http://localhost")
  const response = await get({ request: new Request(url), url, params: {} })
  if (!(response instanceof Response)) throw new Error(`${gate.module} GET did not answer with a Response`)
  return response
}

async function callMountAction(path: string): Promise<unknown> {
  const { runExtensionAction } = await import("#lib/server/console-extension-route.ts")
  const url = new URL(`${path}?op=${EXTENSION_ACTION}`, "http://localhost")
  return runExtensionAction({ request: new Request(url, { method: "POST" }), url }).then(
    () => null,
    (cause: unknown) => cause,
  )
}

async function mountLoadOutcome(path: string): Promise<unknown> {
  const { loadExtensionPage } = await import("#lib/server/console-extension-route.ts")
  const url = new URL(path, "http://localhost")
  return settled(() => loadExtensionPage({ request: new Request(url), url }))
}

async function importedModule(module: string): Promise<Record<string, unknown>> {
  const imported: unknown = await import(pathToFileURL(module).href)
  if (!isRecord(imported)) throw new Error(`${module} did not load as a module`)
  return imported
}

async function callMutating(gate: MutatingApiGate): Promise<Response> {
  const routeExports = new Map(Object.entries(await importedModule(join(ROUTES_DIR, gate.module))))
  const handler = routeExports.get(gate.method)
  if (!isHandler(handler)) throw new Error(`${gate.module} has no ${gate.method} handler`)
  const url = new URL(gate.path, "http://localhost")
  const request = new Request(url, {
    method: gate.method,
    headers: { "content-type": "application/json", "idempotency-key": Bun.randomUUIDv7() },
    body: JSON.stringify(gate.body),
  })
  const response = await handler({ request, url, params: {} })
  if (!(response instanceof Response)) throw new Error(`${gate.module} ${gate.method} did not answer with a Response`)
  return response
}

async function settled(run: () => unknown): Promise<unknown> {
  try {
    return { resolved: await run() }
  } catch (cause) {
    return cause
  }
}

function licenceCard(refused: unknown): unknown {
  if (!isHttpError(refused, 403)) return { notRefused: refused }
  return { code: refused.body.code, view: enterpriseErrorView(403, refused.body) }
}

function expectedLicenceCard(path: string) {
  const route = License.enterpriseNavRouteFor(path)
  return {
    code: "license_required",
    view: {
      kind: "licence",
      access: "needs_enterprise",
      featureLabel: route === null ? null : License.featureLabelOf(route.feature),
    },
  }
}

const API_GATES = [
  ...new Map(ENTERPRISE_NAV_GATES.map((gate) => [`${gate.feature}:${JSON.stringify(gate.api)}`, gate])).values(),
]

beforeEach(() => {
  state.anonymous = false
  state.licenceChecks = []
})

describe("Enterprise APIs behind each navigation entry under a Community licence", () => {
  for (const gate of API_GATES) {
    const api = gate.api
    const label = api.kind === "handler" ? `GET ${api.path}` : `mounted action ${api.path}`

    it(`${label} (${gate.href}) answers 403 license_required for the ${gate.feature} feature`, async () => {
      if (api.kind === "handler") {
        const response = await callHandler(api)
        expect(response.status).toBe(403)
        const body = ErrorBody.parse(await response.json())
        expect(body.error.code).toBe("license_required")
        expect(body.error.details).toEqual({ requirement: "feature", feature: gate.feature })
        return
      }
      const refused = await callMountAction(api.path)
      expect(isHttpError(refused, 403)).toBe(true)
      if (isHttpError(refused)) expect(refused.body.code).toBe("license_required")
    })

    it(`${label} (${gate.href}) answers 401 to an anonymous caller before any licence check`, async () => {
      state.anonymous = true
      if (api.kind === "handler") {
        expect((await callHandler(api)).status).toBe(401)
      } else {
        expect(isHttpError(await callMountAction(api.path), 401)).toBe(true)
      }
      expect(state.licenceChecks).toEqual([])
    })
  }
})

describe("Enterprise write APIs behind the locked pages under a Community licence", () => {
  for (const gate of MUTATING_API_GATES) {
    const label = `${gate.method} ${gate.path}`

    it(`${label} answers 401 to an anonymous caller before any licence check`, async () => {
      state.anonymous = true
      expect((await callMutating(gate)).status).toBe(401)
      expect(state.licenceChecks).toEqual([])
    })

    it(`${label} answers 403 license_required for the ${gate.feature} feature once signed in`, async () => {
      const response = await callMutating(gate)
      expect(response.status).toBe(403)
      const body = ErrorBody.parse(await response.json())
      expect(body.error.code).toBe("license_required")
      expect(body.error.details).toEqual({ requirement: "feature", feature: gate.feature })
    })
  }
})

describe("Every Enterprise route served through the extension mount under a Community licence", () => {
  it("finds the mounted pages to check", () => {
    expect(MOUNTED_PATHS.length).toBeGreaterThan(0)
    for (const path of MOUNTED_PATHS) expect(License.enterpriseNavRouteFor(path)).not.toBeNull()
  })

  for (const path of MOUNTED_PATHS) {
    it(`page ${path} sends an anonymous caller to sign in before any licence check`, async () => {
      state.anonymous = true
      const refused = await mountLoadOutcome(path)
      expect(isRedirect(refused)).toBe(true)
      if (isRedirect(refused)) expect(refused.location.startsWith("/login?returnUrl=")).toBe(true)
      expect(state.licenceChecks).toEqual([])
    })

    it(`page ${path} answers 403 with the feature's licence card once signed in`, async () => {
      expect(licenceCard(await mountLoadOutcome(path))).toEqual(expectedLicenceCard(path))
    })

    it(`a form action on ${path} answers 401 to an anonymous caller before any licence check`, async () => {
      state.anonymous = true
      expect(isHttpError(await callMountAction(path), 401)).toBe(true)
      expect(state.licenceChecks).toEqual([])
    })

    it(`a form action on ${path} answers 403 with the feature's licence card once signed in`, async () => {
      expect(licenceCard(await callMountAction(path))).toEqual(expectedLicenceCard(path))
    })
  }
})
