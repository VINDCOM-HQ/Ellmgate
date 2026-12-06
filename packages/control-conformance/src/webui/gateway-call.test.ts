import { afterAll, describe, expect, it } from "bun:test"
import { DEVICE_PROOF_HEADER, newDeviceKey } from "./device-proof"
import { callGateway, callGatewayWithKey, gatewayRouteUrl } from "./gateway-call"

type Seen = { readonly method: string; readonly path: string; readonly headers: Headers; readonly body: string }

const seen: Seen[] = []

const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(request) {
    const url = new URL(request.url)
    seen.push({
      method: request.method,
      path: `${url.pathname}${url.search}`,
      headers: request.headers,
      body: await request.text(),
    })
    if (url.pathname.endsWith("/refused"))
      return Response.json({ error: { code: "wiki_not_configured" } }, { status: 503 })
    return Response.json({ data: { ok: true } })
  },
})

afterAll(() => server.stop(true))

const caller = { gatewayUrl: `http://127.0.0.1:${server.port}`, accessToken: "a".repeat(40), deviceKey: newDeviceKey() }

describe("WebUI gateway steps", () => {
  it("calls a gateway route as the signed-in WebUI caller with a device proof", async () => {
    const reply = await callGateway(caller, "PUT", "/api/v1/sessions/s1/memory-consent", { memoryAllowed: false })
    expect(reply).toEqual({ status: 200, body: { data: { ok: true } }, errorCode: null })
    const request = seen.at(-1)
    expect(request?.method).toBe("PUT")
    expect(request?.path).toBe("/api/v1/sessions/s1/memory-consent")
    expect(request?.headers.get("authorization")).toBe(`Bearer ${caller.accessToken}`)
    expect(request?.headers.get(DEVICE_PROOF_HEADER)?.split(".").length).toBe(3)
    expect(request?.headers.get("x-ellmgate-client")).toStartWith("webui/")
    expect(JSON.parse(request?.body ?? "null")).toEqual({ memoryAllowed: false })
  })

  it("sends no body on a GET and keeps the query string", async () => {
    await callGateway(caller, "GET", "/api/v1/wiki/retrieval?query=release+policy", { ignored: true })
    expect(seen.at(-1)?.path).toBe("/api/v1/wiki/retrieval?query=release+policy")
    expect(seen.at(-1)?.body).toBe("")
  })

  it("reports the refusal code from the body when the header is absent", async () => {
    const reply = await callGateway(caller, "GET", "/api/v1/wiki/refused", undefined)
    expect(reply.status).toBe(503)
    expect(reply.errorCode).toBe("wiki_not_configured")
  })

  it("refuses paths outside the gateway API", () => {
    expect(() => gatewayRouteUrl("http://127.0.0.1:1", "/internal/v1/x")).toThrow()
    expect(() => gatewayRouteUrl("http://127.0.0.1:1", "//evil.example/api/v1/x")).toThrow()
  })
})

describe("integration key gateway steps", () => {
  const gatewayUrl = `http://127.0.0.1:${server.port}`

  it("calls the model list with the integration key and no device proof", async () => {
    const reply = await callGatewayWithKey(gatewayUrl, "igk_conformance", "GET", "/v1/models", undefined)
    expect(reply.status).toBe(200)
    const request = seen.at(-1)
    expect(request?.path).toBe("/v1/models")
    expect(request?.headers.get("authorization")).toBe("Bearer igk_conformance")
    expect(request?.headers.get(DEVICE_PROOF_HEADER)).toBeNull()
    expect(request?.headers.get("x-ellmgate-client")).toBeNull()
  })

  it("posts a body to an /api/v1/ route", async () => {
    await callGatewayWithKey(
      gatewayUrl,
      "igk_conformance",
      "POST",
      "/api/v1/integration-access-keys/current/rotations",
      {},
    )
    expect(seen.at(-1)?.method).toBe("POST")
    expect(seen.at(-1)?.body).toBe("{}")
    expect(seen.at(-1)?.headers.get("idempotency-key")?.length).toBe(36)
  })

  it("refuses any other path", async () => {
    await expect(callGatewayWithKey(gatewayUrl, "igk_x", "GET", "/internal/v1/gateway/x", undefined)).rejects.toThrow()
  })
})
