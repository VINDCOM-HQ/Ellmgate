import { beforeEach, describe, expect, it, mock } from "bun:test"
import * as actualAgentCaller from "#lib/server/agent-caller.ts"
import { principal } from "#lib/server/route-access.test-fixture.ts"
import { installConsoleRouteMocks } from "../../../../../test/helpers/console-route-mocks"
import {
  ROUTES_ROOT,
  loadHandlers,
  sweepEvent,
  sweptRoute,
  type RouteMethod,
} from "../../../../../test/helpers/route-sweep"

const { access, fake } = installConsoleRouteMocks()

mock.module("#lib/server/agent-caller.ts", () => ({
  ...actualAgentCaller,
  findAgentCallerUser: async () => ({ id: "d1000000-0000-4000-8000-000000000001", enabled: true, suspendedAt: null }),
}))

async function call(path: string, method: RouteMethod, params: Record<string, string>): Promise<Response> {
  const route = sweptRoute(`${ROUTES_ROOT}/api/v1/device/${path}/+server.ts`)
  const handler = (await loadHandlers(route)).find(([candidate]) => candidate === method)?.[1]
  if (!handler) throw new Error(`${method} ${path} has no handler`)
  return handler(sweepEvent(route, method, { params }))
}

beforeEach(() => {
  access.signIn(principal())
  fake.writes.length = 0
})

describe("DELETE /api/v1/device/registrations/[hostname] validates the hostname", () => {
  it.each([["host\u0000name"], ["host\nname"], ["h".repeat(256)]])(
    "answers 400 to the registration hostname %j without writing",
    async (hostname) => {
      expect((await call("registrations/[hostname]", "DELETE", { hostname })).status).toBe(400)
      expect(fake.writes).toEqual([])
    },
  )
})
