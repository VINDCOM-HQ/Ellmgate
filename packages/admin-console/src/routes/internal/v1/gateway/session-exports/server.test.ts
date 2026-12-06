import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import { createMemoryDedupeStore, useDedupeStore } from "#lib/server/operational-log-idempotency.ts"

const SERVICE_TOKEN = "s".repeat(40)
const EXPORT_ID = "0190f0a0-0000-7000-8000-000000000001"
const OWNER_ID = "0190f0a0-0000-7000-8000-000000000002"
const KEY = "0190f0a0-0000-7000-8000-0000000000aa"

const envState = { GATEWAY_TO_CONSOLE_TOKEN: SERVICE_TOKEN, ADMIN_CONSOLE_URL: "https://console.example.com" }
const registrations: unknown[] = []
let refusal: ApiError | null = null

mock.module("#runtime-env", () => ({ env: () => envState }))
mock.module("#lib/server/session-export/gateway.ts", () => ({
  registerGatewayExport: async (_request: Request, body: unknown) => {
    if (refusal) throw refusal
    registrations.push(body)
    return { exportId: EXPORT_ID, ownerUserId: OWNER_ID, purpose: "colleague", expiresAt: "2030-01-01T00:00:00.000Z" }
  },
}))

const { POST } = await import("./+server")

const BODY = {
  ownerSubject: "subject-1",
  ownerEmail: "ann@example.test",
  groups: [],
  title: "Title",
  purpose: "colleague",
  audience: {},
}

function call(options: { token?: string | null; key?: string | null; body?: unknown } = {}) {
  const headers: Record<string, string> = { "content-type": "application/json" }
  const token = options.token === undefined ? SERVICE_TOKEN : options.token
  if (token !== null) headers.authorization = `Bearer ${token}`
  const key = options.key === undefined ? KEY : options.key
  if (key !== null) headers["idempotency-key"] = key
  const request = new Request("https://console.example.com/internal/v1/gateway/session-exports", {
    method: "POST",
    headers,
    body: JSON.stringify(options.body ?? BODY),
  })
  return POST({ request } as never)
}

async function code(response: Response): Promise<string> {
  return ((await response.json()) as { error: { code: string } }).error.code
}

beforeEach(() => {
  registrations.length = 0
  refusal = null
  useDedupeStore(createMemoryDedupeStore())
})

describe("POST /internal/v1/gateway/session-exports", () => {
  it("refuses a caller without the gateway service bearer", async () => {
    expect((await call({ token: null })).status).toBe(401)
    expect((await call({ token: "t".repeat(40) })).status).toBe(401)
    expect(registrations).toEqual([])
  })

  it("passes on the registration's own refusal", async () => {
    refusal = new ApiError(403, "Session exports are disabled by your administrator", "session_exports_disabled")
    const response = await call()
    expect(response.status).toBe(403)
    expect(await code(response)).toBe("session_exports_disabled")
  })

  it("requires a valid Idempotency-Key", async () => {
    const missing = await call({ key: null })
    expect(missing.status).toBe(400)
    expect(await code(missing)).toBe("idempotency_key_required")
    const malformed = await call({ key: "not a key" })
    expect(malformed.status).toBe(400)
    expect(await code(malformed)).toBe("invalid_idempotency_key")
    expect(registrations).toEqual([])
  })

  it("answers 201 with a Location the first time and 200 with the same body on a replay", async () => {
    const first = await call()
    expect(first.status).toBe(201)
    expect(first.headers.get("location")).toBe(`/api/v1/session-exports/${EXPORT_ID}`)
    expect(first.headers.get("cache-control")).toBe("no-store")
    const firstBody = await first.json()
    const replay = await call()
    expect(replay.status).toBe(200)
    expect(replay.headers.get("location")).toBe(`/api/v1/session-exports/${EXPORT_ID}`)
    expect(await replay.json()).toEqual(firstBody)
    expect(registrations).toHaveLength(1)
  })

  it("answers the registration through the contract schema", async () => {
    const response = await call()
    expect(response.status).toBe(201)
    expect(await response.json()).toEqual({
      data: { exportId: EXPORT_ID, ownerUserId: OWNER_ID, purpose: "colleague", expiresAt: "2030-01-01T00:00:00.000Z" },
    })
  })

  it("refuses the same key with a different body", async () => {
    expect((await call()).status).toBe(201)
    const reused = await call({ body: { ...BODY, title: "Other" } })
    expect(reused.status).toBe(409)
    expect(await code(reused)).toBe("idempotency_key_reused")
    expect(registrations).toHaveLength(1)
  })
})
