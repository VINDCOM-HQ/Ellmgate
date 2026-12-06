import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ConsoleGatewayContract } from "@vindcom/platform-core/internal-api/console-gateway"
import { ApiError } from "#lib/server/api-utils.ts"

const SERVICE_TOKEN = "s".repeat(40)
const EXPORT_ID = "0190f0a0-0000-7000-8000-000000000001"
const OWNER_ID = "0190f0a0-0000-7000-8000-000000000002"

const envState = { GATEWAY_TO_CONSOLE_TOKEN: SERVICE_TOKEN }
const checks: Array<{ id: string | undefined; body: unknown }> = []
let refusal: ApiError | null = null
let decision: Record<string, unknown> = allowed()

function allowed(): Record<string, unknown> {
  return {
    exportId: EXPORT_ID,
    allowed: true,
    via: "owner",
    ownerUserId: OWNER_ID,
    ownerDisplayName: "Ann",
    purpose: "colleague",
    expiresAt: "2030-01-01T00:00:00.000Z",
  }
}

mock.module("#runtime-env", () => ({ env: () => envState }))
mock.module("#lib/server/session-export/gateway.ts", () => ({
  authorizeGatewayExport: async (_request: Request, rawId: string | undefined, body: unknown) => {
    if (refusal) throw refusal
    checks.push({ id: rawId, body })
    return decision
  },
}))

const { POST } = await import("./+server")

const VIEWER = { subject: "subject-1", email: "", groups: [] }

function call(options: { token?: string | null; body?: string; contentType?: string; cookie?: boolean } = {}) {
  const headers: Record<string, string> = { "content-type": options.contentType ?? "application/json" }
  const token = options.token === undefined ? SERVICE_TOKEN : options.token
  if (token !== null) headers.authorization = `Bearer ${token}`
  if (options.cookie) headers.cookie = "session=browser"
  const request = new Request(
    `https://console.example.com/internal/v1/gateway/session-exports/${EXPORT_ID}/access-checks`,
    { method: "POST", headers, body: options.body ?? JSON.stringify(VIEWER) },
  )
  return POST({ request, params: { id: EXPORT_ID } } as never)
}

beforeEach(() => {
  checks.length = 0
  refusal = null
  decision = allowed()
})

describe("POST /internal/v1/gateway/session-exports/{exportId}/access-checks", () => {
  it("answers 200 with the decision in the contract envelope", async () => {
    const response = await call()
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    const body = await response.json()
    expect(body).toEqual({ data: allowed() })
    const route = ConsoleGatewayContract.route("gateway.sessionExports.accessCheck")
    expect(route.response?.safeParse(body).success).toBe(true)
    expect(checks).toEqual([{ id: EXPORT_ID, body: VIEWER }])
  })

  it("never sends a decision outside the contract", async () => {
    decision = { ...allowed(), internalNote: "x" }
    expect((await call()).status).toBe(500)
  })

  it("refuses a caller without the gateway service bearer, and a cookie is no substitute", async () => {
    expect((await call({ token: null })).status).toBe(401)
    expect((await call({ token: "t".repeat(40) })).status).toBe(401)
    expect((await call({ token: null, cookie: true })).status).toBe(401)
    expect(checks).toEqual([])
  })

  it("passes on a 404 when the viewer may not see the export, so no other export is disclosed", async () => {
    refusal = new ApiError(404, "Session export not found")
    const response = await call()
    expect(response.status).toBe(404)
    expect(response.headers.get("cache-control")).toBe("no-store")
  })

  it("refuses a body that is not JSON before any check", async () => {
    expect((await call({ body: "{ nope" })).status).toBe(400)
    expect((await call({ contentType: "text/plain" })).status).toBe(415)
    expect(checks).toEqual([])
  })
})
