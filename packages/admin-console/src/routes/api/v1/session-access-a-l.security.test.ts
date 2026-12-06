import { beforeEach, describe, expect, it } from "bun:test"
import { adminPrincipal, principal } from "#lib/server/route-access.test-fixture.ts"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"
import { installConsoleRouteMocks } from "../../../../test/helpers/console-route-mocks"
import {
  concretePathOf,
  enterpriseEditionInstalled,
  isUnsafeMethod,
  startsWithAToL,
  sweepOutcomes,
  sweepRoutes,
  unexpectedOutcomes,
  unknownGatedEndpoints,
  type SweptRoute,
} from "../../../../test/helpers/route-sweep"

const { access } = installConsoleRouteMocks()
const enterpriseInstalled = await enterpriseEditionInstalled()

const OWN_CALLER_FAMILIES = ["/api/v1/device/", "/api/v1/assistant/", "/api/v1/internal/", "/api/v1/browser-sessions"]
const PRE_SESSION_CSRF_EXEMPT = [
  "DELETE /api/v1/browser-sessions/current",
  "POST /api/v1/browser-sessions",
  "POST /api/v1/browser-sessions/current/refreshes",
]
const ENTERPRISE_DELEGATED = ["/api/v1/bot-hosts", "/api/v1/evals", "/api/v1/eval-config"]
const EDITION_GATED_BEFORE_PARAMS: ReadonlySet<string> = new Set([
  "POST /api/v1/bot-host-discord-links/[linkId]/revocation",
  "GET /api/v1/hivemind/abac-policies/[id]",
  "PATCH /api/v1/hivemind/abac-policies/[id]",
  "POST /api/v1/hivemind/abac-policies/[id]/revocation",
  "POST /api/v1/hivemind/abac-policies/[id]/suspension",
  "GET /api/v1/hivemind/jobs/[jobId]",
])

const MEMBER_READABLE: ReadonlySet<string> = new Set([
  "GET /api/v1/admin/rls-bypass",
  "GET /api/v1/commands",
  "GET /api/v1/commands/[id]",
  "GET /api/v1/config-lists",
  "GET /api/v1/config-lists/[configKey]",
  "GET /api/v1/declarative-plugins",
  "GET /api/v1/declarative-plugins/[id]",
  "GET /api/v1/language-policy",
  "GET /api/v1/getting-started",
  "POST /api/v1/getting-started/dismissal",
  "POST /api/v1/config-packs/previews",
])

const allRoutes: SweptRoute[] = sweepRoutes("api/v1", startsWithAToL)
const sessionRoutes = allRoutes.filter((route) => !OWN_CALLER_FAMILIES.some((prefix) => route.path.startsWith(prefix)))
const paramRoutes = sessionRoutes.filter(
  (route) =>
    Object.keys(route.params).length > 0 && !ENTERPRISE_DELEGATED.some((prefix) => route.path.startsWith(prefix)),
)

function withBadIds(route: SweptRoute): Record<string, string> {
  return Object.fromEntries(Object.keys(route.params).map((name) => [name, "not-a-uuid"]))
}

beforeEach(() => {
  access.signIn(adminPrincipal())
})

describe("console session routes a to l", () => {
  it("answers 403 to a signed-in member without permissions, apart from the member-readable handlers", async () => {
    access.signIn(principal())
    const outcomes = await sweepOutcomes(sessionRoutes, () => ({}))
    const guarded = outcomes.filter((outcome) => !MEMBER_READABLE.has(outcome.endpoint))
    expect(guarded.length).toBeGreaterThan(110)
    expect(guarded.filter((outcome) => outcome.status !== 403)).toEqual([])
  })

  it("lists only member-readable handlers that exist", () => {
    const endpoints = new Set(
      sessionRoutes.flatMap((route) => route.methods.map((method) => `${method} ${route.path}`)),
    )
    expect([...MEMBER_READABLE].filter((endpoint) => !endpoints.has(endpoint))).toEqual([])
  })

  it("requires a CSRF token on every unsafe method under a browser session", () => {
    const unguarded = allRoutes.flatMap((route) =>
      route.methods
        .filter(isUnsafeMethod)
        .filter((method) => !requiresCsrfCheck(concretePathOf(route), method))
        .map((method) => `${method} ${route.path}`),
    )
    expect(unguarded.sort()).toEqual(PRE_SESSION_CSRF_EXEMPT)
  })

  it("answers 400 to a path id that is not a UUID before reading anything", async () => {
    expect(paramRoutes.length).toBeGreaterThan(10)
    const outcomes = await sweepOutcomes(paramRoutes, (route) => ({ params: withBadIds(route) }))
    expect(unknownGatedEndpoints(outcomes, EDITION_GATED_BEFORE_PARAMS)).toEqual([])
    expect(
      unexpectedOutcomes(outcomes, { status: 400, editionGated: EDITION_GATED_BEFORE_PARAMS, enterpriseInstalled }),
    ).toEqual([])
  })
})
