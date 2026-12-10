import { afterEach, describe, expect, it } from "bun:test"
import { createGatewayClient, GatewayRequestError } from "./gateway-client"
import { GatewayPathError } from "./gateway-url"

const originalFetch = globalThis.fetch

type Captured = { url: string; method: string; body: string | null; headers: Headers }

function stubGateway(status: number, response: unknown): Captured[] {
  const captured: Captured[] = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    captured.push({
      url: String(input),
      method: (init?.method ?? "GET").toUpperCase(),
      body: typeof init?.body === "string" ? init.body : null,
      headers: new Headers(init?.headers),
    })
    if (status === 204) return new Response(null, { status })
    return new Response(JSON.stringify(response), { status, headers: { "content-type": "application/json" } })
  }) as typeof fetch
  return captured
}

function client() {
  return createGatewayClient({ baseUrl: "http://gateway.test/", enterprise: undefined })
}

afterEach(() => {
  globalThis.fetch = originalFetch
})

describe("the generic gateway JSON request handed to the Enterprise extension", () => {
  it("joins the path to the configured gateway and marks the response uncacheable", async () => {
    const captured = stubGateway(200, { ok: true })
    const body = await client().json("/api/v1/example")
    expect(body).toEqual({ ok: true })
    expect(captured[0]?.url).toBe("http://gateway.test/api/v1/example")
    expect(captured[0]?.method).toBe("GET")
    expect(captured[0]?.headers.get("cache-control")).toBe("no-store")
    expect(captured[0]?.headers.get("accept")).toBe("application/json")
  })

  it("asks for any media type when it reads an attachment blob", async () => {
    const captured = stubGateway(200, { ok: true })
    await client().getAttachmentBlob("ses_1", "msg_1", "att_1")
    expect(captured[0]?.method).toBe("GET")
    expect(captured[0]?.headers.get("accept")).toBe("*/*")
    expect(captured[0]?.headers.get("cache-control")).toBe("no-store")
  })

  it("sends a JSON body with its method", async () => {
    const captured = stubGateway(204, null)
    await client().json("/api/v1/example", { method: "PUT", body: JSON.stringify({ a: 1 }) })
    expect(captured[0]?.method).toBe("PUT")
    expect(captured[0]?.body).toBe('{"a":1}')
    expect(captured[0]?.headers.get("content-type")).toBe("application/json")
  })

  it("refuses a caller-supplied credential and rejects with the gateway status", async () => {
    const captured = stubGateway(403, { error: "forbidden" })
    let failure: unknown
    try {
      await client().json("/api/v1/example", {
        headers: { authorization: "Bearer injected", dpop: "injected", "x-ellmgate-device-proof": "injected" },
      })
    } catch (error) {
      failure = error
    }
    expect(captured[0]?.headers.get("authorization")).toBeNull()
    expect(captured[0]?.headers.get("dpop")).toBeNull()
    expect(captured[0]?.headers.get("x-ellmgate-device-proof")).toBeNull()
    expect(failure).toBeInstanceOf(GatewayRequestError)
    expect((failure as GatewayRequestError).status).toBe(403)
  })
  it.each([
    [".attacker.example/x"],
    ["//evil.example/api/v1/x"],
    ["@evil.example/api/v1/x"],
    ["http://evil.example/api/v1/x"],
    ["/api/v1/../x"],
    ["/v1/example"],
  ])("refuses %p before sending the bearer token or device proof anywhere", async (path) => {
    const captured = stubGateway(200, { ok: true })
    let failure: unknown
    try {
      await client().json(path)
    } catch (error) {
      failure = error
    }
    expect(failure).toBeInstanceOf(GatewayPathError)
    expect(captured).toHaveLength(0)
  })
})

describe("gateway refusals", () => {
  it("carry the house envelope code with fixed client text, never the server message", async () => {
    stubGateway(409, { error: { code: "session_busy", message: "Another turn is running.", status: 409 } })
    const failure = await client()
      .json("/api/v1/example")
      .catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(GatewayRequestError)
    expect((failure as GatewayRequestError).code).toBe("session_busy")
    expect((failure as GatewayRequestError).message).toBe("request failed (409)")
  })

  it("uses the fixed text for a known code", async () => {
    stubGateway(403, { error: { code: "provider_credential_required", message: "server text", status: 403 } })
    const failure = await client()
      .json("/api/v1/example")
      .catch((error: unknown) => error)
    expect((failure as GatewayRequestError).message).toBe("This provider has no API key yet. Ask your administrator to set one up in the admin console.")
  })

  it("says the organisation's policy blocked a Tool Access refusal, never the server text", async () => {
    stubGateway(403, { error: { code: "policy_blocked", message: "matched rule deny-curl", status: 403 } })
    const failure = await client()
      .json("/api/v1/example")
      .catch((error: unknown) => error)
    expect((failure as GatewayRequestError).code).toBe("policy_blocked")
    expect((failure as GatewayRequestError).message).toBe("Blocked by your organisation's policy.")
  })

  it("never reads a flat error string as a code", async () => {
    stubGateway(400, { error: "invalid_request" })
    const failure = await client()
      .json("/api/v1/example")
      .catch((error: unknown) => error)
    expect((failure as GatewayRequestError).code).toBeNull()
    expect((failure as GatewayRequestError).message).not.toBe("invalid_request")
  })
})
