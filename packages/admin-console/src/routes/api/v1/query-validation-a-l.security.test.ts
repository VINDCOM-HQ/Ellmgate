import { beforeEach, describe, expect, it } from "bun:test"
import { adminPrincipal } from "#lib/server/route-access.test-fixture.ts"
import { installConsoleRouteMocks } from "../../../../test/helpers/console-route-mocks"
import {
  ROUTES_ROOT,
  enterpriseEditionInstalled,
  expectedOutcome,
  loadHandlers,
  sweepEvent,
  sweptRoute,
} from "../../../../test/helpers/route-sweep"

const { access } = installConsoleRouteMocks()
const enterpriseInstalled = await enterpriseEditionInstalled()
const EDITION_GATED: ReadonlySet<string> = new Set(["GET /api/v1/dlp-events?unexpectedField=1"])

const BAD_QUERIES: ReadonlyArray<readonly [string, string]> = [
  ["agents", "?limit=0"],
  ["agents", "?unexpectedField=1"],
  ["agents-md/effective", ""],
  ["agents-md/effective", "?userId=not-a-uuid"],
  ["audit-trail", "?limit=many"],
  ["audit-trail", "?unexpectedField=1"],
  ["config-pack-exports", ""],
  ["dlp-events", "?unexpectedField=1"],
  ["enrollment-activations", "?unexpectedField=1"],
  ["enrollment-activations/[id]/user-keys", "?unexpectedField=1"],
  ["enrollment-adoption/device-policy", "?unexpectedField=1"],
  ["enrollment-adoption/devices", ""],
  ["enrollment-adoption/users", ""],
  ["gateway-budget-policies", "?integrationAccessKeyId=not-a-uuid"],
  ["gateway-mcp-tool-allowlists", ""],
  ["gateway-mcp-tool-allowlists", "?integrationAccessKeyId=not-a-uuid"],
  ["integration-access-keys/[id]/usage", "?days=many"],
]

beforeEach(() => {
  access.signIn(adminPrincipal())
})

describe("console route queries a to l are validated", () => {
  it.each(BAD_QUERIES.map(([route, query]) => [`GET /api/v1/${route}${query}`, route, query] as const))(
    "%s answers 400",
    async (label, path, query) => {
      const route = sweptRoute(`${ROUTES_ROOT}/api/v1/${path}/+server.ts`)
      const handler = (await loadHandlers(route)).find(([method]) => method === "GET")?.[1]
      if (!handler) throw new Error(`GET ${path} has no handler`)
      const response = await handler(sweepEvent(route, "GET", { query }))
      const expected = expectedOutcome(label, { status: 400, editionGated: EDITION_GATED, enterpriseInstalled })
      expect(response.status).toBe(expected.status)
      if (expected.code !== undefined) {
        expect(((await response.json()) as { error: { code: string } }).error.code).toBe(expected.code)
      }
    },
  )

  it("names only swept queries as edition gated", () => {
    const labels = new Set(BAD_QUERIES.map(([route, query]) => `GET /api/v1/${route}${query}`))
    expect([...EDITION_GATED].filter((label) => !labels.has(label))).toEqual([])
  })
})
