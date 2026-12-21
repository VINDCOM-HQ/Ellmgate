import { beforeEach, describe, expect, it } from "bun:test"
import { FOREIGN_TENANT_ID, HOME_TENANT_ID, adminPrincipal } from "#lib/server/route-access.test-fixture.ts"
import { installConsoleRouteMocks } from "../../../../test/helpers/console-route-mocks"
import {
  ROUTES_ROOT,
  SAMPLE_UUID,
  enterpriseEditionInstalled,
  loadHandlers,
  startsWithAToL,
  sweepEvent,
  sweepOutcomes,
  sweepRoutes,
  sweptRoute,
  unexpectedOutcomes,
  unknownGatedEndpoints,
  type RouteMethod,
  type SweptRoute,
} from "../../../../test/helpers/route-sweep"

const OWN_FAMILIES = /^\/api\/v1\/(device|internal|bot-hosts|evals|eval-config|assistant|console-changes)(\/|$)/
const CALLER_KEYED = new Set(["/api/v1/config-lists/[configKey]"])
const EDITION_GATED: ReadonlySet<string> = new Set(["POST /api/v1/bot-host-discord-links/[linkId]/revocation"])

const BODIES: Readonly<Record<string, Record<string, unknown>>> = {
  "PATCH /api/v1/agents-md/assignments/users/[userId]": { templateId: SAMPLE_UUID },
  "PATCH /api/v1/agents-md/templates/[id]": { description: "Shared conventions" },
  "PATCH /api/v1/commands/[id]": { name: "review" },
  "PATCH /api/v1/declarative-plugins/[id]": { description: "Weather lookups" },
  "PATCH /api/v1/departments/[id]": { name: "Finance" },
  "PATCH /api/v1/enrollment-activations/[id]/user-key-cap": { cap: null },
  "PATCH /api/v1/integration-access-keys/[id]": { label: "Build agent" },
  "PATCH /api/v1/integration-key-policies/[id]": { enabled: false },
  "POST /api/v1/integration-key-policies/[id]/approvals": { userId: SAMPLE_UUID },
  "PATCH /api/v1/integration-key-policies/[id]/approvals/[approvalId]": { enabled: false },
  "PATCH /api/v1/integration-service-accounts/[id]": { label: "Build agent" },
  "POST /api/v1/user-keys/[id]/revocation": { block: true },
  "POST /api/v1/integration-access-keys/[id]/rotations": { overlapSeconds: 0 },
}

const MARKER = "seeded-row-marker"
const COLLECTIONS = [
  "/api/v1/agents",
  "/api/v1/agents-md/assignments",
  "/api/v1/agents-md/templates",
  "/api/v1/commands",
  "/api/v1/declarative-plugins",
  "/api/v1/department-idp-rules",
]

const owner = { tenantId: FOREIGN_TENANT_ID }
const tables = new Proxy(
  {},
  {
    get: () => [
      {
        id: SAMPLE_UUID,
        tenantId: owner.tenantId,
        userId: SAMPLE_UUID,
        activationId: SAMPLE_UUID,
        name: MARKER,
        label: MARKER,
        description: MARKER,
        email: MARKER,
        hostname: MARKER,
        scopeType: "integration_key",
        periodType: "daily",
        capabilityKind: "mcp_tool",
        capabilityNameNormalised: "search",
      },
    ],
  },
) as Record<string, Record<string, unknown>[]>

const { access } = installConsoleRouteMocks(tables)
const enterpriseInstalled = await enterpriseEditionInstalled()

const routes: SweptRoute[] = sweepRoutes("api/v1", startsWithAToL).filter(
  (route) => Object.keys(route.params).length > 0 && !OWN_FAMILIES.test(route.path) && !CALLER_KEYED.has(route.path),
)

function bodyFor(route: SweptRoute, method: RouteMethod): string {
  return JSON.stringify(BODIES[`${method} ${route.path}`] ?? {})
}

async function outcomesWithRowsIn(tenantId: string) {
  owner.tenantId = tenantId
  return sweepOutcomes(routes, (route, method) => ({ body: bodyFor(route, method) }))
}

beforeEach(() => {
  access.signIn(adminPrincipal())
})

describe("console item routes a to l refuse objects in a foreign tenant", () => {
  it("answers 404 for every object that belongs to a foreign tenant", async () => {
    const outcomes = await outcomesWithRowsIn(FOREIGN_TENANT_ID)
    expect(outcomes.length).toBeGreaterThan(30)
    expect(unknownGatedEndpoints(outcomes, EDITION_GATED)).toEqual([])
    expect(unexpectedOutcomes(outcomes, { status: 404, editionGated: EDITION_GATED, enterpriseInstalled })).toEqual([])
  })

  it("finds the same objects when they belong to the caller's tenant", async () => {
    const outcomes = await outcomesWithRowsIn(HOME_TENANT_ID)
    expect(outcomes.filter((outcome) => outcome.status === 404)).toEqual([])
  })
})

async function collectionBodies(tenantId: string): Promise<string[]> {
  owner.tenantId = tenantId
  return Promise.all(
    COLLECTIONS.map(async (path) => {
      const route = sweptRoute(`${ROUTES_ROOT}${path}/+server.ts`)
      const handler = (await loadHandlers(route)).find(([method]) => method === "GET")?.[1]
      if (!handler) throw new Error(`GET ${path} has no handler`)
      const response = await handler(sweepEvent(route, "GET"))
      expect(response.status).toBe(200)
      return response.text()
    }),
  )
}

describe("console collection reads a to l list only the caller's tenant", () => {
  it("leaves out rows that belong to a foreign tenant", async () => {
    const bodies = await collectionBodies(FOREIGN_TENANT_ID)
    expect(COLLECTIONS.filter((_path, index) => bodies[index]?.includes(MARKER))).toEqual([])
  })

  it("lists the same rows when they belong to the caller's tenant", async () => {
    const bodies = await collectionBodies(HOME_TENANT_ID)
    expect(COLLECTIONS.filter((_path, index) => !bodies[index]?.includes(MARKER))).toEqual([])
  })
})
