import { beforeEach, describe, expect, it, mock } from "bun:test"
import { GLOBAL_ADMINISTRATOR_PERMISSIONS } from "#lib/built-in-roles.ts"
import { readdirSync, readFileSync } from "node:fs"
import { dirname, join, sep } from "node:path"
import { pathToFileURL } from "node:url"
import { isHttpError } from "@sveltejs/kit"
import { License } from "@vindcom/platform-core/schemas/license"
import { featureAccessMessage } from "@vindcom/platform-core/schemas/license-access"
import { licenseFeatureRequired } from "@vindcom/platform-core/http/license-refusal"
import { z } from "zod"
import {
  ENTERPRISE_NAV_GATES,
  GATE_TENANT,
  communityLicenceContext,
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

mock.module("#lib/server/enterprise/loaders/hivemind-console.ts", () => ({
  loadHiveMindConsole: async () => ({ courier: { isConfigured: () => false } }),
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

const WIKI_ROUTES_DIR = join(ROUTES_DIR, "wiki")

const WIKI_DEEP_LINK_PARAMS: Readonly<Record<string, string>> = { page: "start", candidateId: "candidate-1" }

type WikiServerModule = {
  readonly module: string
  readonly path: string
  readonly source: string
}

function wikiPathOf(module: string): string {
  const directory = dirname(module).split(sep).join("/")
  const segments = directory === "." ? "" : `/${directory}`
  return `/wiki${segments}`.replaceAll(/\[([^\]]+)\]/g, (_match, name: string) => WIKI_DEEP_LINK_PARAMS[name] ?? "x")
}

function wikiServerModules(): readonly WikiServerModule[] {
  return readdirSync(WIKI_ROUTES_DIR, { recursive: true, encoding: "utf8" })
    .filter((entry) => entry.endsWith("+page.server.ts"))
    .sort()
    .map((module) => ({
      module,
      path: wikiPathOf(module),
      source: readFileSync(join(WIKI_ROUTES_DIR, module), "utf8"),
    }))
}

const WIKI_SERVER_MODULES = wikiServerModules()

const WIKI_PAGE_LOADS = WIKI_SERVER_MODULES.filter((entry) => entry.source.includes("loadWikiPage("))

const WIKI_ACTION_MODULES = WIKI_SERVER_MODULES.filter((entry) => entry.source.includes("runWikiAction("))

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

async function callWikiAction(path: string): Promise<unknown> {
  const { requireWikiAction } = await import("#lib/server/wiki-route.ts")
  return requireWikiAction({ request: new Request(new URL(path, "http://localhost")) }).then(
    () => null,
    (cause: unknown) => cause,
  )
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

function wikiEvent(path: string, method: "GET" | "POST") {
  const url = new URL(path, "http://localhost")
  return {
    request: new Request(url, { method }),
    url,
    params: WIKI_DEEP_LINK_PARAMS,
    parent: async () => ({ tenantId: GATE_TENANT, isAdmin: true, hiveMindEntitled: true, courierConfigured: false }),
  }
}

async function settled(run: () => unknown): Promise<unknown> {
  try {
    return { resolved: await run() }
  } catch (cause) {
    return cause
  }
}

async function wikiLoadOutcome(entry: WikiServerModule): Promise<unknown> {
  const load = (await importedModule(join(WIKI_ROUTES_DIR, entry.module))).load
  if (!isHandler(load)) throw new Error(`${entry.module} has no load function`)
  return settled(() => load(wikiEvent(entry.path, "GET")))
}

async function wikiActionOutcomes(entry: WikiServerModule): Promise<ReadonlyArray<readonly [string, unknown]>> {
  const actions = (await importedModule(join(WIKI_ROUTES_DIR, entry.module))).actions
  if (!isRecord(actions)) throw new Error(`${entry.module} has no actions`)
  return Promise.all(
    Object.entries(actions).map(async ([name, action]) => {
      if (!isHandler(action)) throw new Error(`${entry.module} action ${name} is not a function`)
      const outcome = await settled(() => action(wikiEvent(`${entry.path}?/${name}`, "POST")))
      return [name, outcome] as const
    }),
  )
}

function hiveMindLicenceCard(refused: unknown): unknown {
  if (!isHttpError(refused, 403)) return { notRefused: refused }
  return { code: refused.body.code, view: enterpriseErrorView(403, refused.body) }
}

const HIVEMIND_LICENCE_CARD = {
  code: "license_required",
  view: { kind: "licence", access: "needs_enterprise", featureLabel: "HiveMind Wiki" },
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
    const label = api.kind === "handler" ? `GET ${api.path}` : `wiki action ${api.path}`

    it(`${label} (${gate.href}) answers 403 license_required for the ${gate.feature} feature`, async () => {
      if (api.kind === "handler") {
        const response = await callHandler(api)
        expect(response.status).toBe(403)
        const body = ErrorBody.parse(await response.json())
        expect(body.error.code).toBe("license_required")
        expect(body.error.details).toEqual({ requirement: "feature", feature: gate.feature })
        return
      }
      const refused = await callWikiAction(api.path)
      expect(isHttpError(refused, 403)).toBe(true)
      if (isHttpError(refused)) expect(refused.body.code).toBe("license_required")
    })

    it(`${label} (${gate.href}) answers 401 to an anonymous caller before any licence check`, async () => {
      state.anonymous = true
      if (api.kind === "handler") {
        expect((await callHandler(api)).status).toBe(401)
      } else {
        expect(isHttpError(await callWikiAction(api.path), 401)).toBe(true)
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

describe("Every /wiki page and form action under a Community licence", () => {
  it("finds the wiki page loads and form actions to check", () => {
    expect(WIKI_PAGE_LOADS.map((entry) => entry.path)).toEqual(
      expect.arrayContaining([
        "/wiki",
        "/wiki/page/start",
        "/wiki/source-compiler/candidate-1",
        "/wiki/operations/lab",
      ]),
    )
    expect(WIKI_ACTION_MODULES.map((entry) => entry.path)).toEqual(
      expect.arrayContaining(["/wiki/policy", "/wiki/source-compiler/candidate-1", "/wiki/source-compiler/intake"]),
    )
  })

  for (const entry of WIKI_PAGE_LOADS) {
    it(`page ${entry.path} answers 401 to an anonymous caller before any licence check`, async () => {
      state.anonymous = true
      expect(isHttpError(await wikiLoadOutcome(entry), 401)).toBe(true)
      expect(state.licenceChecks).toEqual([])
    })

    it(`page ${entry.path} answers 403 with the HiveMind licence card once signed in`, async () => {
      expect(hiveMindLicenceCard(await wikiLoadOutcome(entry))).toEqual(HIVEMIND_LICENCE_CARD)
    })
  }

  for (const entry of WIKI_ACTION_MODULES) {
    it(`every form action on ${entry.path} answers 401 to an anonymous caller before any licence check`, async () => {
      state.anonymous = true
      const outcomes = await wikiActionOutcomes(entry)
      expect(outcomes.length).toBeGreaterThan(0)
      expect(outcomes.map(([name, outcome]) => [name, isHttpError(outcome, 401)])).toEqual(
        outcomes.map(([name]) => [name, true]),
      )
      expect(state.licenceChecks).toEqual([])
    })

    it(`every form action on ${entry.path} answers 403 with the HiveMind licence card once signed in`, async () => {
      const outcomes = await wikiActionOutcomes(entry)
      expect(outcomes.map(([name, outcome]) => [name, hiveMindLicenceCard(outcome)])).toEqual(
        outcomes.map(([name]) => [name, HIVEMIND_LICENCE_CARD]),
      )
    })
  }
})
