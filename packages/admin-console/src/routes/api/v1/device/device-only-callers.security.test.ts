import { beforeEach, describe, expect, it, mock } from "bun:test"
import * as actualAgentCaller from "#lib/server/agent-caller.ts"
import * as actualAuth from "#lib/server/auth.ts"
import * as actualAudit from "#lib/server/audit.ts"
import * as actualRequestGate from "#lib/server/enrollment/request-gate.ts"
import { principal } from "#lib/server/route-access.test-fixture.ts"
import type { SessionData } from "#lib/server/session-store.ts"
import { installConsoleRouteMocks } from "../../../../../test/helpers/console-route-mocks"
import { ROUTES_ROOT, sweepOutcomes, sweptRoute, type SweptRoute } from "../../../../../test/helpers/route-sweep"

const SESSION_CAPABLE_ROUTES = [
  "audit-events",
  "bootstrap",
  "config",
  "events",
  "heartbeats",
  "observability/logs",
  "shadow-ai",
  "web-category-packs/[sha256]",
  "config-signing-key",
  "registrations/[hostname]",
]

const ENDPOINT_COUNT = 11

const BROWSER_SESSION: SessionData = {
  id: "browser-session",
  csrfToken: "csrf",
  tenantId: "",
  userId: "",
  email: "owner@corp.example",
  displayName: "Owner",
  groups: [],
  directoryId: "",
  idpType: "local",
  idpToken: "",
  idpTokenExp: 0,
  refreshToken: null,
  createdAt: 0,
  lastActivityAt: 0,
  idleTimeoutMs: 0,
  absoluteTimeoutMs: 0,
  createdFromIp: "127.0.0.1",
}

const state = {
  browser: true,
  gateCalls: [] as string[],
  denials: [] as number[],
}

const { access } = installConsoleRouteMocks()

mock.module("#lib/server/auth.ts", () => ({
  ...actualAuth,
  requireAuth: async (request: Request) => {
    const context = await access.requireAuth(request)
    return state.browser ? { ...context, session: { ...BROWSER_SESSION, tenantId: context.tenantId } } : context
  },
  requireRole: access.requireRole,
}))
mock.module("#lib/server/audit.ts", () => ({
  ...actualAudit,
  auditLog: async () => undefined,
  auditLogAccessDenial: async (params: { status: number }) => {
    state.denials.push(params.status)
  },
}))
mock.module("#lib/server/enrollment/request-gate.ts", () => ({
  ...actualRequestGate,
  enrollmentGate: async (_request: Request, purpose: string) => {
    state.gateCalls.push(purpose)
    return { kind: "continue", activation: null, userKey: null, responseHeaders: {} }
  },
}))
mock.module("#lib/server/agent-caller.ts", () => ({
  ...actualAgentCaller,
  findAgentCallerUser: async () => ({
    id: "d1000000-0000-4000-8000-000000000001",
    enabled: true,
    suspendedAt: null,
  }),
}))

const routes: SweptRoute[] = SESSION_CAPABLE_ROUTES.map((path) =>
  sweptRoute(`${ROUTES_ROOT}/api/v1/device/${path}/+server.ts`),
)

beforeEach(() => {
  access.signIn(principal({ flags: { manage_platform: true } }))
  state.browser = true
  state.gateCalls.length = 0
  state.denials.length = 0
})

describe("device routes accept device callers only", () => {
  it("refuses an owner browser session on every session-capable device endpoint with device_caller_required", async () => {
    const outcomes = await sweepOutcomes(routes, () => ({ body: "{}" }))
    expect(outcomes.length).toBe(ENDPOINT_COUNT)
    expect(outcomes.filter((outcome) => outcome.status !== 403 || outcome.code !== "device_caller_required")).toEqual(
      [],
    )
  })

  it("refuses the browser session before the enrolment gate runs, whatever the enrolled device mode", async () => {
    await sweepOutcomes(routes, () => ({ body: "{}" }))
    expect(state.gateCalls).toEqual([])
  })

  it("audits every refused browser session as an access denial", async () => {
    await sweepOutcomes(routes, () => ({ body: "{}" }))
    expect(state.denials).toEqual(Array.from({ length: ENDPOINT_COUNT }, () => 403))
  })

  it("accepts a device caller on every endpoint and runs the enrolment gate where the route has one", async () => {
    state.browser = false
    const outcomes = await sweepOutcomes(routes, () => ({ body: "{}" }))
    expect(outcomes.filter((outcome) => outcome.code === "device_caller_required")).toEqual([])
    expect(outcomes.filter((outcome) => outcome.status === 401)).toEqual([])
    expect(state.gateCalls.length).toBe(9)
    expect(state.denials).toEqual([])
  })

  it("answers 401 to an anonymous caller, not device_caller_required", async () => {
    access.signOut()
    const outcomes = await sweepOutcomes(routes, () => ({ body: "{}" }))
    expect(outcomes.filter((outcome) => outcome.status !== 401)).toEqual([])
  })
})
