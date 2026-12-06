import { afterEach, describe, expect, it } from "bun:test"
import { HouseClient } from "@vindcom/platform-core/http/client-header"
import { REQUEST_ID_HEADER } from "@vindcom/platform-core/http/request-id"
import {
  createGatewayClient,
  GatewayRequestError,
  IDEMPOTENCY_KEY_HEADER,
  toolApprovalRefusalOf,
} from "./gateway-client"

const originalFetch = globalThis.fetch
const SESSION_ID = "0192f1c2-7a4e-7b1d-9c3a-5e6f7a8b9c0d"
const APPROVAL_ID = "0b0c7e5e-3f4a-4c4e-9d0e-7a1b2c3d4e5f"

type Captured = { url: string; method: string; body: string | null; headers: Headers }

function stubGateway(status: number, response?: unknown): Captured[] {
  const captured: Captured[] = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    captured.push({
      url: String(input),
      method: (init?.method ?? "GET").toUpperCase(),
      body: typeof init?.body === "string" ? init.body : null,
      headers: new Headers(init?.headers),
    })
    if (response === undefined) return new Response(null, { status })
    return new Response(JSON.stringify(response), { status, headers: { "content-type": "application/json" } })
  }) as typeof fetch
  return captured
}

function refusal(status: number, code: string) {
  return { error: { code, message: "server text", status } }
}

function client() {
  return createGatewayClient({ baseUrl: "http://gateway.test/", enterprise: undefined })
}

afterEach(() => {
  globalThis.fetch = originalFetch
})

describe("decideToolApproval", () => {
  it("posts exactly the decision to the approval's decision path", async () => {
    for (const decision of ["allow_once", "allow_always", "deny"] as const) {
      const captured = stubGateway(204)
      const result = await client().decideToolApproval(SESSION_ID, APPROVAL_ID, decision)
      expect(result).toEqual({ ok: true })
      expect(captured).toHaveLength(1)
      expect(captured[0]?.method).toBe("POST")
      expect(captured[0]?.url).toBe(
        `http://gateway.test/api/v1/sessions/${SESSION_ID}/approvals/${APPROVAL_ID}/decision`,
      )
      expect(captured[0]?.body).toBe(JSON.stringify({ decision }))
    }
  })

  it("encodes both path segments", async () => {
    const captured = stubGateway(204)
    await client().decideToolApproval("s/../x", "a?b#c", "deny")
    expect(captured[0]?.url).toBe("http://gateway.test/api/v1/sessions/s%2F..%2Fx/approvals/a%3Fb%23c/decision")
  })

  it("sends the gateway identity and JSON headers like its other calls, without an idempotency key", async () => {
    const captured = stubGateway(204)
    await client().decideToolApproval(SESSION_ID, APPROVAL_ID, "allow_once")
    const headers = captured[0]?.headers
    expect(headers?.get("content-type")).toBe("application/json")
    expect(headers?.get("cache-control")).toBe("no-store")
    expect(headers?.get(HouseClient.HEADER)).toBe(HouseClient.current("webui"))
    expect(headers?.get(REQUEST_ID_HEADER)).toBeTruthy()
    expect(headers?.has(IDEMPOTENCY_KEY_HEADER)).toBe(false)
  })

  it("refuses a decision outside the contract before sending", async () => {
    const captured = stubGateway(204)
    const failure = await client()
      .decideToolApproval(SESSION_ID, APPROVAL_ID, JSON.parse('"allow_forever"'))
      .catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(Error)
    expect(captured).toEqual([])
  })

  it("returns approval_not_pending when the request is no longer waiting", async () => {
    stubGateway(404, refusal(404, "approval_not_pending"))
    expect(await client().decideToolApproval(SESSION_ID, APPROVAL_ID, "allow_once")).toEqual({
      ok: false,
      code: "approval_not_pending",
    })
  })

  it("returns allow_always_not_permitted when the policy asks every time", async () => {
    stubGateway(409, refusal(409, "allow_always_not_permitted"))
    expect(await client().decideToolApproval(SESSION_ID, APPROVAL_ID, "allow_always")).toEqual({
      ok: false,
      code: "allow_always_not_permitted",
    })
  })

  it("throws for an authentication refusal or an unlisted code", async () => {
    for (const [status, code] of [
      [401, "unauthorized"],
      [403, "forbidden"],
      [404, "not_found"],
      [409, "session_busy"],
    ] as const) {
      stubGateway(status, refusal(status, code))
      const failure = await client()
        .decideToolApproval(SESSION_ID, APPROVAL_ID, "deny")
        .catch((error: unknown) => error)
      expect(failure).toBeInstanceOf(GatewayRequestError)
      expect((failure as GatewayRequestError).status).toBe(status)
    }
  })
})

describe("toolApprovalRefusalOf", () => {
  it("reads only the two approval refusals on their own statuses", () => {
    expect(toolApprovalRefusalOf(new GatewayRequestError(404, "x", "approval_not_pending"))).toBe(
      "approval_not_pending",
    )
    expect(toolApprovalRefusalOf(new GatewayRequestError(500, "x", "approval_not_pending"))).toBeNull()
    expect(toolApprovalRefusalOf(new GatewayRequestError(409, "x", null))).toBeNull()
    expect(toolApprovalRefusalOf(new Error("approval_not_pending"))).toBeNull()
  })
})
