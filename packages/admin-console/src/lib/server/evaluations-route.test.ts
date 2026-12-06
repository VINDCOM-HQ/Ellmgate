import { beforeEach, describe, expect, it, mock } from "bun:test"
import { readdirSync, statSync } from "node:fs"
import { join, relative, sep } from "node:path"
import { UNAVAILABLE_ENTERPRISE_MODULE_MESSAGE } from "@ellmgate-ai/util/enterprise-module-absence"
import { ApiError } from "#lib/server/api-utils.ts"

const TENANT = "11110000-0000-4000-8000-000000000001"
const RUN = "22220000-0000-4000-8000-000000000002"
const ROUTES_DIR = join(import.meta.dir, "..", "..", "routes")
const METHODS = ["GET", "POST", "PATCH", "DELETE"] as const
const INTERNAL_ROUTES = [
  "internal/v1/gateway/evals/claims/+server.ts",
  "internal/v1/gateway/evals/runs/[runId]/heartbeats/+server.ts",
  "internal/v1/gateway/evals/runs/[runId]/results/+server.ts",
  "internal/v1/gateway/evals/runs/[runId]/completion/+server.ts",
] as const

const state = { licensed: true, audits: 0, broken: false, serviceAuthorised: true, licenceChecks: 0 }

mock.module("@vindcom/admin-console-enterprise/evaluations", () => ({
  createEvaluationsConsole: () => {
    if (state.broken) throw new SyntaxError("Unexpected token in the installed module")
    throw new Error(UNAVAILABLE_ENTERPRISE_MODULE_MESSAGE)
  },
}))

mock.module("#lib/server/auth.ts", () => ({
  requireRole: async () => ({ tenantId: TENANT, userId: "user-1", email: "admin@example.test", roles: ["admin"] }),
}))

mock.module("#lib/server/gateway-auth.ts", () => ({
  requireGatewayService: () => {
    if (!state.serviceAuthorised) throw new ApiError(401, "Unauthorized")
  },
}))

const deploymentTenantLookups: string[] = []

mock.module("#lib/server/gateway-tenant.ts", () => ({
  gatewayDeploymentTenantId: async () => {
    deploymentTenantLookups.push(TENANT)
    return TENANT
  },
}))

mock.module("#lib/server/audit.ts", () => ({
  auditLog: async () => {
    state.audits += 1
  },
}))

function requireLicensed(): void {
  state.licenceChecks += 1
  if (!state.licensed)
    throw new ApiError(403, "Enterprise licence with the evaluations feature is required", "license_required")
}

mock.module("#lib/server/edition-gates.ts", () => ({
  requireEvaluationsLicense: async () => requireLicensed(),
  requireDeploymentLicenseFeature: async () => requireLicensed(),
}))

type RouteHandler = (event: unknown) => Promise<Response>
type RouteModule = Partial<Record<(typeof METHODS)[number], RouteHandler>>

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry)
    return statSync(full).isDirectory() ? walk(full) : [full]
  })
}

function adminRouteFiles(): string[] {
  return ["eval-config", "evals"]
    .flatMap((root) => walk(join(ROUTES_DIR, "api", "v1", root)))
    .filter((file) => file.endsWith(`${sep}+server.ts`))
    .map((file) => relative(ROUTES_DIR, file).split(sep).join("/"))
}

function routeEvent(path: string, method: string) {
  const url = new URL(`http://localhost/${path}`)
  const body = method === "GET" || method === "DELETE" ? undefined : JSON.stringify({})
  return {
    request: new Request(url, { method, body, headers: { "content-type": "application/json" } }),
    url,
    params: { id: RUN, runId: RUN },
  }
}

async function exportedHandlers(path: string): Promise<Array<readonly [string, RouteHandler]>> {
  const mod: RouteModule = await import(join(ROUTES_DIR, path))
  return METHODS.flatMap((method) => {
    const handler = mod[method]
    return handler ? [[method, handler] as const] : []
  })
}

async function responses(paths: readonly string[]): Promise<Array<{ route: string; status: number; code: unknown }>> {
  const results = await Promise.all(
    paths.map(async (path) => {
      const handlers = await exportedHandlers(path)
      return Promise.all(
        handlers.map(async ([method, handler]) => {
          const response = await handler(routeEvent(path, method))
          const body = (await response.json()) as { error: { code: string } }
          return { route: `${method} ${path}`, status: response.status, code: body.error.code }
        }),
      )
    }),
  )
  return results.flat()
}

beforeEach(() => {
  state.licensed = true
  state.audits = 0
  state.broken = false
  state.serviceAuthorised = true
  state.licenceChecks = 0
})

describe("evaluations route shells without the Enterprise package", () => {
  it("discovers every admin evaluations route shell", async () => {
    const files = adminRouteFiles()
    expect(files.length).toBe(14)
    const handlers = await Promise.all(files.map(exportedHandlers))
    expect(handlers.every((list) => list.length > 0)).toBe(true)
  })

  it("answers 403 license_required on every admin route when licensed", async () => {
    const results = await responses(adminRouteFiles())
    expect(results.length).toBeGreaterThan(13)
    expect(results.filter((r) => r.status !== 403 || r.code !== "license_required")).toEqual([])
    expect(state.audits).toBe(0)
  })

  it("answers 403 license_required on every internal gateway route when licensed", async () => {
    const results = await responses(INTERNAL_ROUTES)
    expect(results.length).toBe(INTERNAL_ROUTES.length)
    expect(results.filter((r) => r.status !== 403 || r.code !== "license_required")).toEqual([])
  })

  it("checks the licence before the edition", async () => {
    state.licensed = false
    const results = await responses([...adminRouteFiles(), ...INTERNAL_ROUTES])
    expect(results.filter((r) => r.status !== 403 || r.code !== "license_required")).toEqual([])
  })

  it("refuses a bad service token on every internal gateway route before the licence check", async () => {
    state.serviceAuthorised = false
    state.licensed = false
    const results = await responses(INTERNAL_ROUTES)
    expect(results.filter((r) => r.status !== 401)).toEqual([])
    expect(state.licenceChecks).toBe(0)
  })

  it("rejects invalid run identifiers with 400 before the licence check", async () => {
    state.licensed = false
    const runRoutes = INTERNAL_ROUTES.filter((path) => path.includes("[runId]"))
    const statuses = await Promise.all(
      runRoutes.map(async (path) => {
        const handlers = await exportedHandlers(path)
        const [, handler] = handlers[0]!
        const event = routeEvent(path, "POST")
        const response = await handler({ ...event, params: { runId: "../etc" } })
        return response.status
      }),
    )
    expect(statuses).toEqual(runRoutes.map(() => 400))
    expect(state.licenceChecks).toBe(0)
  })

  it("derives the run's tenant on the server, never from the request", async () => {
    deploymentTenantLookups.length = 0
    const runRoutes = INTERNAL_ROUTES.filter((path) => path.includes("[runId]"))
    await responses(runRoutes)
    expect(deploymentTenantLookups).toEqual(runRoutes.map(() => TENANT))
  })

  it("answers 503 on every route when the installed module fails to load", async () => {
    state.broken = true
    const results = await responses([...adminRouteFiles(), ...INTERNAL_ROUTES])
    expect(results.filter((r) => r.status !== 503)).toEqual([])
    expect(state.audits).toBe(0)
  })
})
