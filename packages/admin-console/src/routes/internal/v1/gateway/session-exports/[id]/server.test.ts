import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"

const SERVICE_TOKEN = "s".repeat(40)
const EXPORT_ID = "0190f0a0-0000-7000-8000-000000000001"

const envState = { GATEWAY_TO_CONSOLE_TOKEN: SERVICE_TOKEN }
const deletions: Array<{ id: string | undefined; subject: string | null }> = []
let refusal: ApiError | null = null

mock.module("#runtime-env", () => ({ env: () => envState }))
mock.module("#lib/server/session-export/gateway.ts", () => ({
  deleteGatewayExport: async (request: Request, rawId: string | undefined) => {
    if (refusal) throw refusal
    deletions.push({ id: rawId, subject: request.headers.get("x-user-subject") })
  },
}))

const { DELETE } = await import("./+server")

function call(options: { token?: string | null; id?: string; cookie?: boolean } = {}) {
  const headers: Record<string, string> = { "x-user-subject": "subject-1", "x-user-groups": "engineering" }
  const token = options.token === undefined ? SERVICE_TOKEN : options.token
  if (token !== null) headers.authorization = `Bearer ${token}`
  if (options.cookie) headers.cookie = "session=browser"
  const id = options.id ?? EXPORT_ID
  const request = new Request(`https://console.example.com/internal/v1/gateway/session-exports/${id}`, {
    method: "DELETE",
    headers,
  })
  return DELETE({ request, params: { id } } as never)
}

async function code(response: Response): Promise<string> {
  return ((await response.json()) as { error: { code: string } }).error.code
}

beforeEach(() => {
  deletions.length = 0
  refusal = null
})

describe("DELETE /internal/v1/gateway/session-exports/{exportId}", () => {
  it("answers the catalogued 204 with no body and no-store", async () => {
    const response = await call()
    expect(response.status).toBe(204)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(await response.text()).toBe("")
    expect(deletions).toEqual([{ id: EXPORT_ID, subject: "subject-1" }])
  })

  it("refuses a caller without the gateway service bearer, and a cookie is no substitute", async () => {
    expect((await call({ token: null })).status).toBe(401)
    expect((await call({ token: "t".repeat(40) })).status).toBe(401)
    expect((await call({ token: null, cookie: true })).status).toBe(401)
    expect(deletions).toEqual([])
  })

  it("answers 503 when the service integration is not configured", async () => {
    envState.GATEWAY_TO_CONSOLE_TOKEN = ""
    try {
      expect((await call()).status).toBe(503)
    } finally {
      envState.GATEWAY_TO_CONSOLE_TOKEN = SERVICE_TOKEN
    }
    expect(deletions).toEqual([])
  })

  it("passes on a 404 for an export the forwarded user may not delete, so no other export is disclosed", async () => {
    refusal = new ApiError(404, "Session export not found")
    const response = await call()
    expect(response.status).toBe(404)
    expect(response.headers.get("cache-control")).toBe("no-store")
  })

  it("passes on a malformed export id as 400 and a legal hold as 409", async () => {
    refusal = new ApiError(400, "The request is not valid", "invalid_request")
    expect(await code(await call({ id: "not-an-id" }))).toBe("invalid_request")
    refusal = new ApiError(409, "This session export is on legal hold and cannot be deleted", "legal_hold")
    const held = await call()
    expect(held.status).toBe(409)
    expect(await code(held)).toBe("legal_hold")
  })
})
