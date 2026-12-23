import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test"
import * as auth from "#lib/server/auth.ts"
import * as gatewayAuth from "#lib/server/gateway-auth.ts"
import * as gatewayTenant from "#lib/server/gateway-tenant.ts"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"
import {
  adminPrincipal,
  createAccessSimulator,
  createFakeDb,
  FOREIGN_TENANT_ID,
  HOME_TENANT_ID,
  principal,
  routeEvent,
} from "#lib/server/route-access.test-fixture.ts"

const homeId = "10000000-0000-4000-8000-000000000001"
const foreignId = "20000000-0000-4000-8000-000000000002"
const access = createAccessSimulator()
const fake = createFakeDb({
  llm_config: [
    { id: homeId, tenantId: HOME_TENANT_ID, providerId: "ollama", enabled: true, modelId: "gemma4:lab" },
    { id: foreignId, tenantId: FOREIGN_TENANT_ID, providerId: "ollama", enabled: true, modelId: "gemma4:foreign" },
  ],
})

mock.module("#lib/server/auth.ts", () => ({ ...auth, requireRole: access.requireRole }))
mock.module("#lib/server/gateway-tenant.ts", () => ({
  ...gatewayTenant,
  assertDeploymentTenant: async () => undefined,
}))
mock.module("#lib/server/gateway-auth.ts", () => ({
  ...gatewayAuth,
  gatewayServiceTarget: () => ({
    status: "configured",
    baseUrl: "https://gateway.example.test",
    authorization: "Bearer test-service-credential",
  }),
}))
mock.module("#db", () => ({ db: fake.db }))

const { POST } = await import("./+server")

function path(id: string): string {
  return `/api/v1/models/${id}/connection-check`
}

function check(id: string) {
  return POST(routeEvent(`https://console.example.test${path(id)}`, { method: "POST" }, { id }))
}

beforeEach(() => access.signIn(adminPrincipal()))
afterEach(() => mock.restore())

test("requires CSRF protection for the connection check", () => {
  expect(requiresCsrfCheck(path(homeId), "POST")).toBe(true)
})

test("requires authentication and manage AI access", async () => {
  const send = spyOn(globalThis, "fetch")
  access.signOut()
  expect((await check(homeId)).status).toBe(401)
  access.signIn(principal())
  expect((await check(homeId)).status).toBe(403)
  expect(send).not.toHaveBeenCalled()
})

test("rejects malformed model IDs and does not use another deployment’s model", async () => {
  const send = spyOn(globalThis, "fetch")
  expect((await check("invalid")).status).toBe(400)
  expect((await check(foreignId)).status).toBe(404)
  expect(send).not.toHaveBeenCalled()
})

test("checks the saved model and returns only the Gateway status", async () => {
  const send = spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ data: { status: "reachable" } }))
  const response = await check(homeId)
  expect(response.status).toBe(200)
  expect(response.headers.get("cache-control")).toBe("no-store")
  expect(await response.json()).toEqual({ data: { status: "reachable" } })
  expect(send).toHaveBeenCalledWith(
    "https://gateway.example.test/internal/v1/console/ollama/connection-check",
    expect.objectContaining({ method: "POST", body: JSON.stringify({ modelId: "gemma4:lab" }), redirect: "error" }),
  )
})

test("normalises unexpected upstream responses", async () => {
  spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ data: { status: "unexpected" } }))
  expect(await (await check(homeId)).json()).toEqual({ data: { status: "unavailable" } })
})
