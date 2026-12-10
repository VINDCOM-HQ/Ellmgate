import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"

const SERVICE_TOKEN = "s".repeat(40)
const EXPORT_ID = "0190f0a0-0000-7000-8000-000000000001"
const PERSON_ID = "0190f0a0-0000-7000-8000-000000000002"

const envState = { GATEWAY_TO_CONSOLE_TOKEN: SERVICE_TOKEN }
const calls: Array<{ kind: "read" | "update"; id: string | undefined; subject: string | null; body?: unknown }> = []
let refusal: ApiError | null = null

const view = {
  exportId: EXPORT_ID,
  purpose: "colleague",
  status: "live",
  expiresAt: "2026-12-30T00:00:00.000Z",
  legalHold: false,
  audience: [{ kind: "user", id: PERSON_ID, name: "Bea", email: "bea@example.test", includeSubDepartments: false }],
}

mock.module("#runtime-env", () => ({ env: () => envState }))
mock.module("#lib/server/session-export/gateway-audience.ts", () => ({
  readGatewayAudience: async (request: Request, rawId: string | undefined) => {
    if (refusal) throw refusal
    calls.push({ kind: "read", id: rawId, subject: request.headers.get("x-user-subject") })
    return view
  },
  updateGatewayAudience: async (request: Request, rawId: string | undefined, body: unknown) => {
    if (refusal) throw refusal
    calls.push({ kind: "update", id: rawId, subject: request.headers.get("x-user-subject"), body })
    return view
  },
}))

const { GET, PATCH } = await import("./+server")

type Options = { token?: string | null; cookie?: boolean; body?: string; type?: string }

function request(method: "GET" | "PATCH", options: Options = {}) {
  const headers: Record<string, string> = { "x-user-subject": "subject-1", "x-user-groups": "engineering" }
  const token = options.token === undefined ? SERVICE_TOKEN : options.token
  if (token !== null) headers.authorization = `Bearer ${token}`
  if (options.cookie) headers.cookie = "session=browser"
  if (method === "PATCH") headers["content-type"] = options.type ?? "application/json"
  return new Request(`https://console.example.com/internal/v1/gateway/session-exports/${EXPORT_ID}/audience`, {
    method,
    headers,
    body: method === "PATCH" ? (options.body ?? JSON.stringify({ audience: { users: [PERSON_ID] } })) : undefined,
  })
}

const read = (options: Options = {}) => GET({ request: request("GET", options), params: { id: EXPORT_ID } } as never)
const update = (options: Options = {}) =>
  PATCH({ request: request("PATCH", options), params: { id: EXPORT_ID } } as never)

async function code(response: Response): Promise<string> {
  return ((await response.json()) as { error: { code: string } }).error.code
}

beforeEach(() => {
  calls.length = 0
  refusal = null
})

describe("GET and PATCH /internal/v1/gateway/session-exports/{exportId}/audience", () => {
  it("answers the owner's audience in the data envelope with no-store", async () => {
    const response = await read()
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(await response.json()).toEqual({ data: view })
    expect(calls).toEqual([{ kind: "read", id: EXPORT_ID, subject: "subject-1" }])
  })

  it("passes the new audience on and answers the updated view", async () => {
    const response = await update()
    expect(response.status).toBe(200)
    expect((await response.json()).data.audience).toHaveLength(1)
    expect(calls).toEqual([
      { kind: "update", id: EXPORT_ID, subject: "subject-1", body: { audience: { users: [PERSON_ID] } } },
    ])
  })

  it("refuses a caller without the gateway service bearer on both methods, and a cookie is no substitute", async () => {
    for (const call of [read, update]) {
      expect((await call({ token: null })).status).toBe(401)
      expect((await call({ token: "t".repeat(40) })).status).toBe(401)
      expect((await call({ token: null, cookie: true })).status).toBe(401)
    }
    expect(calls).toEqual([])
  })

  it("answers 503 when the service integration is not configured", async () => {
    envState.GATEWAY_TO_CONSOLE_TOKEN = ""
    try {
      expect((await read()).status).toBe(503)
      expect((await update()).status).toBe(503)
    } finally {
      envState.GATEWAY_TO_CONSOLE_TOKEN = SERVICE_TOKEN
    }
    expect(calls).toEqual([])
  })

  it("refuses a body that is not JSON before any change", async () => {
    expect((await update({ type: "text/plain" })).status).toBe(415)
    expect((await update({ body: "{not json" })).status).toBe(400)
    expect(calls).toEqual([])
  })

  it("passes on a 404 for a non-owner, a 400 for a bad audience and a 409 for a held or ended export", async () => {
    refusal = new ApiError(404, "Session export not found")
    expect((await read()).status).toBe(404)
    expect((await update()).status).toBe(404)
    refusal = new ApiError(400, "The request is not valid", "invalid_request")
    expect(await code(await update())).toBe("invalid_request")
    refusal = new ApiError(409, "held", "legal_hold")
    const held = await update()
    expect(held.status).toBe(409)
    expect(await code(held)).toBe("legal_hold")
    refusal = new ApiError(409, "ended", "export_inactive")
    expect(await code(await update())).toBe("export_inactive")
  })
})
