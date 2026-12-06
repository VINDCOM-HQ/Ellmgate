import { describe, expect, it } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { clientHeaderValue } from "./engine-client.js"
import { ClientHeaderValue, MAX_REPLY_BYTES, engineErrorOf, engineHttpRequest, parseEngineJson } from "./engine-http.js"
import { isUuidV7 } from "./request-id.js"

const EXCHANGES = join(import.meta.dir, "..", "..", "contract", "v1", "exchanges")

describe("ClientHeaderValue", () => {
  it("matches the header every recorded exchange sends", () => {
    const headers = readdirSync(EXCHANGES).map(
      (file) =>
        z
          .object({ request: z.object({ headers: z.record(z.string(), z.string()) }) })
          .parse(JSON.parse(readFileSync(join(EXCHANGES, file), "utf8"))).request.headers["x-ellmgate-client"],
    )
    expect(headers.length).toBeGreaterThan(0)
    for (const header of headers) expect(ClientHeaderValue.safeParse(header).success).toBe(true)
    expect(headers).toContain(clientHeaderValue({ type: "tui", version: "0.1.0" }))
  })
})

describe("engineErrorOf", () => {
  it("reads the house error envelope, with or without a request id", () => {
    const error = { code: "console_unavailable", message: "m", status: 503, retryAfterSeconds: 30 }
    expect(engineErrorOf(503, { error })).toEqual(error)
    const withId = { ...error, requestId: "0192f1c2-7a4e-7b1d-9c3a-5e6f7a8b9c0d" }
    expect(engineErrorOf(503, { error: withId })).toEqual(withId)
  })

  it.each([
    ["a flat body", { code: "x", message: "m" }],
    ["a mismatched status", { error: { code: "x", message: "m", status: 400 } }],
    ["an invalid code", { error: { code: "X-1", message: "m", status: 503 } }],
    ["an empty message", { error: { code: "x", message: "", status: 503 } }],
    ["an unknown field", { error: { code: "x", message: "m", status: 503, name: "legacy" } }],
    ["nothing", undefined],
  ])("ignores %s", (_name, body) => {
    expect(engineErrorOf(503, body)).toBeNull()
  })
})

describe("parseEngineJson", () => {
  it("drops empty, oversized and malformed bodies", () => {
    expect(parseEngineJson("")).toBeUndefined()
    expect(parseEngineJson("{")).toBeUndefined()
    expect(parseEngineJson(`"${"a".repeat(MAX_REPLY_BYTES)}"`)).toBeUndefined()
    expect(parseEngineJson('{"a":1}')).toEqual({ a: 1 })
  })
})

describe("engineHttpRequest", () => {
  const endpoint = {
    baseUrl: "http://127.0.0.1:4096/",
    clientHeader: clientHeaderValue({ type: "desktop", version: "1.0.0" }),
    headers: { Authorization: "Basic abc" },
  }

  it("sends the handshake, a fresh UUIDv7 request id and a JSON body", () => {
    const request = engineHttpRequest(endpoint, {
      method: "POST",
      path: "/api/v1/provisioning/applications",
      body: { a: 1 },
    })
    expect(request.url).toBe("http://127.0.0.1:4096/api/v1/provisioning/applications")
    expect(request.headers["x-ellmgate-client"]).toBe("desktop/1.0.0; api=1; rev=1")
    expect(isUuidV7(request.headers["x-request-id"] ?? "")).toBe(true)
    expect(request.headers["Content-Type"]).toBe("application/json")
    expect(request.headers.Authorization).toBe("Basic abc")
    expect(request.body).toBe('{"a":1}')
  })

  it("sends Accept and no Content-Type on a GET", () => {
    const request = engineHttpRequest(endpoint, { method: "GET", path: "/api/v1/system/version", query: { a: "b c" } })
    expect(request.url).toBe("http://127.0.0.1:4096/api/v1/system/version?a=b+c")
    expect(request.headers.Accept).toBe("application/json")
    expect(request.headers["Content-Type"]).toBeUndefined()
    expect(request.body).toBeUndefined()
  })

  it("refuses a malformed client header", () => {
    expect(() =>
      engineHttpRequest({ ...endpoint, clientHeader: "desktop/1.0\r\nx: y" }, { method: "GET", path: "/" }),
    ).toThrow()
  })
})
