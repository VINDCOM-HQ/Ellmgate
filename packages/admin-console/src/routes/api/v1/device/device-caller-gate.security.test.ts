import { beforeEach, describe, expect, it, mock } from "bun:test"
import * as actualAgentCaller from "#lib/server/agent-caller.ts"
import * as actualRequestGate from "#lib/server/enrollment/request-gate.ts"
import { adminPrincipal, principal } from "#lib/server/route-access.test-fixture.ts"
import { installConsoleRouteMocks } from "../../../../../test/helpers/console-route-mocks"
import { ROUTES_ROOT, sweepOutcomes, sweptRoute, type SweptRoute } from "../../../../../test/helpers/route-sweep"

const GATED_ROUTES = [
  "audit-events",
  "bootstrap",
  "config",
  "events",
  "heartbeats",
  "observability/logs",
  "shadow-ai",
  "web-category-packs/[sha256]",
]

const state = {
  gate: "refuse" as "refuse" | "pass",
  suspended: false,
  gateCalls: [] as string[],
}

const { access } = installConsoleRouteMocks()

mock.module("#lib/server/enrollment/request-gate.ts", () => ({
  ...actualRequestGate,
  enrollmentGate: async (_request: Request, purpose: string) => {
    state.gateCalls.push(purpose)
    return state.gate === "refuse"
      ? {
          kind: "respond",
          response: Response.json(
            { error: { code: "enrollment_required", message: "An enrolled device is required" } },
            { status: 403 },
          ),
        }
      : { kind: "continue", activation: null, userKey: null, responseHeaders: {} }
  },
}))
mock.module("#lib/server/agent-caller.ts", () => ({
  ...actualAgentCaller,
  findAgentCallerUser: async () => ({
    id: "d1000000-0000-4000-8000-000000000001",
    enabled: true,
    suspendedAt: state.suspended ? new Date("2026-01-01T00:00:00Z") : null,
  }),
}))

const routes: SweptRoute[] = GATED_ROUTES.map((path) => sweptRoute(`${ROUTES_ROOT}/api/v1/device/${path}/+server.ts`))

beforeEach(() => {
  access.signIn(principal())
  state.gate = "refuse"
  state.suspended = false
  state.gateCalls.length = 0
})

describe("gated console device routes refuse a caller the enrolment gate refuses", () => {
  it("answers the gate's 403 on every gated handler", async () => {
    const outcomes = await sweepOutcomes(routes, () => ({ body: "{}" }))
    expect(outcomes.length).toBe(9)
    expect(outcomes.filter((outcome) => outcome.status !== 403 || outcome.code !== "enrollment_required")).toEqual([])
    expect(state.gateCalls.length).toBe(9)
  })

  it("answers 403 to an admin console session the gate refuses, because a console role is not a device", async () => {
    access.signIn(adminPrincipal())
    const outcomes = await sweepOutcomes(routes, () => ({ body: "{}" }))
    expect(outcomes.filter((outcome) => outcome.status !== 403)).toEqual([])
  })

  it("answers 403 account_suspended to a suspended caller on every handler that refuses suspended callers", async () => {
    state.suspended = true
    state.gate = "pass"
    const outcomes = await sweepOutcomes(routes, () => ({ body: "{}" }))
    const refused = outcomes.filter((outcome) => outcome.code === "account_suspended")
    expect(refused.every((outcome) => outcome.status === 403)).toBe(true)
    expect(refused.length).toBeGreaterThan(4)
  })
})
