import { describe, expect, it, mock } from "bun:test"
import * as actualEnv from "#runtime-env"
import { FOREIGN_TENANT_ID, HOME_TENANT_ID } from "#lib/server/route-access.test-fixture.ts"
import { installConsoleRouteMocks } from "../../../../../test/helpers/console-route-mocks"
import {
  SAMPLE_UUID,
  enterpriseEditionInstalled,
  loadHandlers,
  sweepEvent,
  sweepOutcomes,
  sweepRoutes,
  unexpectedOutcomes,
  unknownGatedEndpoints,
  type SweptRoute,
} from "../../../../../test/helpers/route-sweep"

const SERVICE_TOKEN = "gateway-to-console-token-for-validation-sweep"
const FOREIGN_SUBJECT = "foreign-tenant-subject"
const ENTERPRISE_DELEGATED = "/internal/v1/gateway/evals/"
const EDITION_GATED_BEFORE_BODY: ReadonlySet<string> = new Set([
  "POST /internal/v1/gateway/canary-trips",
  "POST /internal/v1/gateway/dlp-events",
  "POST /internal/v1/gateway/logs",
])

mock.module("#runtime-env", () => ({
  ...actualEnv,
  env: () => ({ GATEWAY_TO_CONSOLE_TOKEN: SERVICE_TOKEN }),
}))

installConsoleRouteMocks({
  tenant: [
    { id: HOME_TENANT_ID, isDeploymentTenant: true, idpDirectoryId: "home-directory" },
    { id: FOREIGN_TENANT_ID, isDeploymentTenant: false, idpDirectoryId: "foreign-directory" },
  ],
  user: [
    { id: SAMPLE_UUID, tenantId: HOME_TENANT_ID, idpUserId: "home-subject", enabled: true, suspendedAt: null },
    {
      id: crypto.randomUUID(),
      tenantId: FOREIGN_TENANT_ID,
      idpUserId: FOREIGN_SUBJECT,
      enabled: true,
      suspendedAt: null,
    },
  ],
  llm_config: [
    {
      tenantId: FOREIGN_TENANT_ID,
      providerId: "foreign-tenant-provider",
      modelId: "foreign-tenant-model",
      enabled: true,
      allowedRoleIds: [],
      providerConfigEnc: null,
    },
  ],
})

const routes: SweptRoute[] = sweepRoutes("internal/v1/gateway", () => true).filter(
  (route) => !route.path.startsWith(ENTERPRISE_DELEGATED),
)
const bodyRoutes = routes
  .map((route) => ({ ...route, methods: route.methods.filter((method) => method === "POST") }))
  .filter((route) => route.methods.length > 0)
const userRoutes = routes.filter((route) => route.path.startsWith("/internal/v1/gateway/users/[userId]/"))
const authorised = { authorization: `Bearer ${SERVICE_TOKEN}` }
const enterpriseInstalled = await enterpriseEditionInstalled()
const badBody = { status: 400, editionGated: EDITION_GATED_BEFORE_BODY, enterpriseInstalled }

describe("console internal gateway request validation", () => {
  it("discovers the body-carrying routes", () => {
    expect(bodyRoutes.length).toBeGreaterThan(25)
  })

  it("answers 400 to a body that is not JSON", async () => {
    const outcomes = await sweepOutcomes(bodyRoutes, () => ({ headers: authorised, body: "{" }))
    expect(unknownGatedEndpoints(outcomes, EDITION_GATED_BEFORE_BODY)).toEqual([])
    expect(unexpectedOutcomes(outcomes, badBody)).toEqual([])
  })

  it("answers 400 to a body carrying only an unknown field", async () => {
    const outcomes = await sweepOutcomes(bodyRoutes, () => ({
      headers: authorised,
      body: JSON.stringify({ unexpectedField: true }),
    }))
    expect(unexpectedOutcomes(outcomes, badBody)).toEqual([])
  })

  it("answers 400 to a JSON array body", async () => {
    const outcomes = await sweepOutcomes(bodyRoutes, () => ({ headers: authorised, body: "[]" }))
    expect(unexpectedOutcomes(outcomes, badBody)).toEqual([])
  })
})

describe("console internal gateway user routes stay inside the deployment tenant", () => {
  it("discovers the user-scoped routes", () => {
    expect(userRoutes.length).toBeGreaterThan(6)
  })

  it("never accepts a write for a subject that exists only in a foreign tenant", async () => {
    const writes = userRoutes
      .map((route) => ({ ...route, methods: route.methods.filter((method) => method === "POST") }))
      .filter((route) => route.methods.length > 0)
    const outcomes = await sweepOutcomes(writes, (route) => ({
      headers: authorised,
      params: { ...route.params, userId: FOREIGN_SUBJECT },
      body: JSON.stringify({}),
    }))
    expect(outcomes.length).toBeGreaterThan(4)
    expect(outcomes.filter((outcome) => outcome.status < 400)).toEqual([])
  })

  it("answers 404 to a quota call for a subject that exists only in a foreign tenant", async () => {
    const quota = userRoutes.filter((route) => /quota\/(checks|reservations|settlements)$/.test(route.path))
    const outcomes = await sweepOutcomes(quota, (route) => ({
      headers: authorised,
      params: { ...route.params, userId: FOREIGN_SUBJECT },
      body: "{",
    }))
    expect(outcomes.map((outcome) => outcome.status)).toEqual([404, 404, 404])
  })

  it("reports a foreign-tenant subject as disabled", async () => {
    const route = userRoutes.find((candidate) => candidate.path.endsWith("/status"))
    if (!route) throw new Error("the status route is missing")
    const handlers = await loadHandlers(route)
    const [, handler] = handlers[0] ?? []
    if (!handler) throw new Error("the status handler is missing")
    const response = await handler(
      sweepEvent(route, "GET", { headers: authorised, params: { userId: FOREIGN_SUBJECT } }),
    )
    expect(response.status).toBe(200)
    expect(((await response.json()) as { data: { enabled: boolean } }).data.enabled).toBe(false)
  })

  it("never returns a foreign tenant's rows from a user-scoped read", async () => {
    const reads = userRoutes
      .map((route) => ({ ...route, methods: route.methods.filter((method) => method === "GET") }))
      .filter((route) => route.methods.length > 0)
    const bodies = await Promise.all(
      reads.map(async (route) => {
        const [[, handler] = []] = await loadHandlers(route)
        if (!handler) return ""
        const response = await handler(
          sweepEvent(route, "GET", { headers: authorised, params: { userId: FOREIGN_SUBJECT } }),
        )
        return response.text()
      }),
    )
    expect(reads.length).toBeGreaterThan(3)
    expect(bodies.filter((body) => body.includes("foreign-tenant"))).toEqual([])
  })
})
