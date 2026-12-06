import { describe, expect, it } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import z from "zod"
import { EngineErrorResponse, type EngineEndpoint, type EngineHttpRequest } from "@ellmgate-ai/sdk/engine-http"
import { HANDSHAKE_CODES } from "@ellmgate-ai/sdk/handshake"
import { EngineEnrollment } from "@vindcom/platform-core/enrollment/engine-enrollment"

const CONTRACT = join(import.meta.dir, "..", "..", "..", "sdk")
const EXCHANGES = join(CONTRACT, "contract", "v1", "exchanges")
const OPERATIONS = [
  "getDeviceEnrollment",
  "startDeviceEnrollment",
  "completeDeviceEnrollment",
  "cancelDeviceEnrollment",
  "removeDeviceEnrollment",
] as const

const Exchange = z.object({
  operationId: z.string(),
  request: z.object({
    headers: z.record(z.string(), z.string()),
    body: z.unknown().optional(),
    query: z.record(z.string(), z.string()).optional(),
    pathParams: z.record(z.string(), z.string()).optional(),
  }),
  response: z.object({ status: z.number().int(), body: z.unknown().optional() }),
})
type Exchange = z.infer<typeof Exchange>

const OpenApi = z.object({
  paths: z.record(z.string(), z.record(z.string(), z.unknown())),
})

function recorded(): ReadonlyArray<{ readonly file: string; readonly exchange: Exchange }> {
  return readdirSync(EXCHANGES)
    .filter((file) => OPERATIONS.some((operation) => file.startsWith(`${operation}.`)))
    .sort()
    .map((file) => ({ file, exchange: Exchange.parse(JSON.parse(readFileSync(join(EXCHANGES, file), "utf8"))) }))
}

function routeOf(operationId: string): { readonly path: string; readonly method: string } {
  const spec = OpenApi.parse(JSON.parse(readFileSync(join(CONTRACT, "openapi.v1.json"), "utf8")))
  const found = Object.entries(spec.paths).flatMap(([path, methods]) =>
    Object.entries(methods)
      .filter(([, operation]) => z.object({ operationId: z.literal(operationId) }).safeParse(operation).success)
      .map(([method]) => ({ path, method: method.toUpperCase() })),
  )
  const [route] = found
  if (found.length !== 1 || !route) throw new Error(`operation ${operationId} not found once`)
  return route
}

const FINGERPRINT = "0123456789abcdef0123456789abcdef"
const PENDING_ID = "p1"
const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const LINK = "ellmgate://enrol?token=abc"
const ENDPOINT: EngineEndpoint = {
  baseUrl: "http://127.0.0.1:4096/",
  clientHeader: "vscode/0.1.0; api=1; rev=1",
  headers: { Authorization: "Basic x" },
}

type Answer = { readonly status: number; readonly body: string }

function fakeTransport(answers: Answer[]) {
  const requests: EngineEnrollment.Request[] = []
  const queue = [...answers]
  const transport: EngineEnrollment.Transport = async (request) => {
    requests.push(request)
    const next = queue.shift()
    if (!next) throw new Error("no reply queued")
    return EngineEnrollment.replyFromHttp(request, next)
  }
  return { transport, requests }
}

function typedTransport(reply: unknown): EngineEnrollment.Transport {
  return async () => reply
}

const loose = (value: unknown): unknown => value
const json = (status: number, body: unknown): Answer => ({
  status,
  body: body === undefined ? "" : JSON.stringify(body),
})
const envelope = (status: number, code: string, extra: Record<string, unknown> = {}) =>
  json(status, { error: { code, message: "engine text", status, ...extra } })

function flowIdOf(exchange: Exchange): string {
  return exchange.request.pathParams?.flowId ?? ""
}

function pathOf(route: string, exchange: Exchange): string {
  return route.replace("{flowId}", encodeURIComponent(flowIdOf(exchange)))
}

async function drive(client: EngineEnrollment.Client, exchange: Exchange) {
  if (exchange.operationId === "getDeviceEnrollment") return client.status()
  if (exchange.operationId === "removeDeviceEnrollment")
    return client.unenroll(EngineEnrollment.Scope.parse(exchange.request.query?.scope))
  if (exchange.operationId === "cancelDeviceEnrollment") return client.cancel(flowIdOf(exchange))
  if (exchange.operationId === "completeDeviceEnrollment") {
    const body = EngineEnrollment.CompletionRequest.parse(exchange.request.body)
    return client.confirm(flowIdOf(exchange), body.deploymentFingerprint)
  }
  const start = EngineEnrollment.StartRequest.parse(exchange.request.body)
  if ("link" in start) return client.prepare({ kind: "link", link: start.link })
  return client.prepare({ kind: "token", consoleUrl: start.consoleUrl, token: start.token })
}

function successOf(exchange: Exchange): unknown {
  if (exchange.response.status === 204) return { ok: true, value: null }
  return { ok: true, value: z.object({ data: z.unknown() }).parse(exchange.response.body).data }
}

describe("EngineEnrollment against the recorded v1 exchanges", () => {
  const exchanges = recorded()

  it("covers every enrolment operation", () => {
    expect(new Set(exchanges.map((entry) => entry.exchange.operationId))).toEqual(new Set(OPERATIONS))
  })

  it.each(exchanges.map((entry) => [entry.file, entry.exchange] as const))(
    "%s: sends the recorded request and reads the recorded answer",
    async (_file, exchange) => {
      const { transport, requests } = fakeTransport([json(exchange.response.status, exchange.response.body)])
      const result = await drive(EngineEnrollment.client(transport), exchange)
      const [sent] = requests
      if (!sent) throw new Error("nothing sent")
      const route = routeOf(exchange.operationId)
      expect(loose({ operationId: sent.operationId, method: sent.method, path: sent.path })).toEqual({
        operationId: exchange.operationId,
        method: route.method,
        path: pathOf(route.path, exchange),
      })
      expect(loose("body" in sent ? sent.body : undefined)).toEqual(exchange.request.body)
      expect(loose("query" in sent ? sent.query : undefined)).toEqual(exchange.request.query)

      const http = EngineEnrollment.httpRequest(
        { ...ENDPOINT, clientHeader: exchange.request.headers["x-ellmgate-client"] ?? "" },
        sent,
      )
      const search = exchange.request.query ? `?${new URLSearchParams(exchange.request.query)}` : ""
      expect(http.url).toBe(`http://127.0.0.1:4096${pathOf(route.path, exchange)}${search}`)
      expect(loose(http.method)).toBe(route.method)
      expect(http.headers["x-ellmgate-client"]).toBe(exchange.request.headers["x-ellmgate-client"])
      expect(http.body === undefined ? undefined : JSON.parse(http.body)).toEqual(exchange.request.body)

      if (exchange.response.status < 300) {
        expect(loose(result)).toEqual(successOf(exchange))
        return
      }
      const refusal = EngineErrorResponse.parse(exchange.response.body).error
      const expected =
        refusal.retryAfterSeconds === undefined
          ? { ok: false, code: refusal.code }
          : { ok: false, code: refusal.code, retryAfter: refusal.retryAfterSeconds }
      expect(loose(result)).toEqual(expected)
      expect(JSON.stringify(result)).not.toContain(refusal.message)
    },
  )
})

describe("EngineEnrollment requests", () => {
  it("sends JSON with the client header, the caller's credentials and no Origin", () => {
    const http = EngineEnrollment.httpRequest(ENDPOINT, {
      operationId: "completeDeviceEnrollment",
      method: "POST",
      path: `${EngineEnrollment.flowPath(PENDING_ID)}/completion`,
      body: { deploymentFingerprint: FINGERPRINT },
    })
    expect(http).toEqual({
      url: "http://127.0.0.1:4096/api/v1/device-enrollment/authorizations/p1/completion",
      method: "POST",
      headers: {
        Authorization: "Basic x",
        Accept: "application/json",
        "x-ellmgate-client": "vscode/0.1.0; api=1; rev=1",
        "x-request-id": expect.stringMatching(UUID_V7),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ deploymentFingerprint: FINGERPRINT }),
    })
  })

  it("lets the client header win over a caller header of the same name", () => {
    const http = EngineEnrollment.httpRequest(
      { ...ENDPOINT, headers: { "x-ellmgate-client": "tui/9.9.9; api=1; rev=9" } },
      { operationId: "getDeviceEnrollment", method: "GET", path: EngineEnrollment.PATH },
    )
    expect(http.headers["x-ellmgate-client"]).toBe(ENDPOINT.clientHeader)
    expect(http.body).toBeUndefined()
  })

  it("refuses to build a request without a valid client header", () => {
    expect(() =>
      EngineEnrollment.httpRequest(
        { ...ENDPOINT, clientHeader: "vscode/0.1.0" },
        { operationId: "getDeviceEnrollment", method: "GET", path: EngineEnrollment.PATH },
      ),
    ).toThrow()
  })

  it("routes every call through an HTTP sender", async () => {
    const sent: EngineHttpRequest[] = []
    const transport = EngineEnrollment.httpTransport(
      async () => ENDPOINT,
      async (request) => {
        sent.push(request)
        return {
          status: 200,
          body: JSON.stringify({ data: { enrollment: { state: "unenrolled" }, consoleNotified: true } }),
        }
      },
    )
    const result = await EngineEnrollment.client(transport).unenroll("machine")
    expect(result).toEqual({ ok: true, value: { enrollment: { state: "unenrolled" }, consoleNotified: true } })
    expect(sent.map((request) => [request.method, request.url])).toEqual([
      ["DELETE", "http://127.0.0.1:4096/api/v1/device-enrollment/credential?scope=machine"],
    ])
  })
})

describe("EngineEnrollment replies", () => {
  it("reads the handshake refusals as their own codes", async () => {
    for (const code of HANDSHAKE_CODES) {
      const { transport } = fakeTransport([envelope(409, code)])
      expect(await EngineEnrollment.client(transport).status()).toEqual({ ok: false, code })
    }
  })

  it.each([
    ["an unknown refusal code", envelope(409, "something_new")],
    ["a refusal without the envelope", json(409, { code: "fingerprint_mismatch", message: "x" })],
    ["an envelope whose status disagrees", envelope(400, "fingerprint_mismatch", { status: 409 })],
    ["an envelope with unknown fields", envelope(409, "fingerprint_mismatch", { hint: "x" })],
    ["a success that does not match the schema", json(200, { data: { state: "enrolled", extra: true } })],
    ["a status with a machine section", json(200, { data: { state: "enrolled", machine: {} } })],
    ["a status without its data envelope", json(200, { state: "enrolled" })],
    ["an envelope with fields beside data", json(200, { data: { state: "enrolled" }, extra: true })],
    ["a body that is not JSON", { status: 200, body: "<html>" }],
    ["a status without a body", { status: 502, body: "" }],
  ])("reports %s as an unexpected reply", async (_name, reply) => {
    const { transport } = fakeTransport([reply])
    expect(await EngineEnrollment.client(transport).status()).toEqual({ ok: false, code: "unexpected_reply" })
  })

  it("reports a transport failure as engine_unreachable", async () => {
    const transport: EngineEnrollment.Transport = async () => {
      throw new Error("connection refused")
    }
    expect(await EngineEnrollment.client(transport).status()).toEqual({ ok: false, code: "engine_unreachable" })
  })

  it("refuses to send a malformed confirmation", async () => {
    const { transport, requests } = fakeTransport([])
    const client = EngineEnrollment.client(transport)
    expect(await client.confirm("", FINGERPRINT)).toEqual({ ok: false, code: "invalid_request" })
    expect(await client.confirm("p 1", FINGERPRINT)).toEqual({ ok: false, code: "invalid_request" })
    expect(await client.confirm(PENDING_ID, "XYZ")).toEqual({ ok: false, code: "invalid_request" })
    expect(requests).toEqual([])
  })

  it("starts only from a link or a console and token, never an anchor", () => {
    const anchor = { consoleUrl: "https://c.example", anchor: { v: 1 } }
    expect(EngineEnrollment.StartRequest.safeParse(anchor).success).toBe(false)
    expect(EngineEnrollment.StartRequest.safeParse({ link: LINK }).success).toBe(true)
    expect(EngineEnrollment.StartRequest.safeParse({ action: "prepare", link: LINK }).success).toBe(false)
  })

  it("cancels a flow with a DELETE on the flow and reads the 204", async () => {
    const { transport, requests } = fakeTransport([{ status: 204, body: "" }])
    expect(await EngineEnrollment.client(transport).cancel(PENDING_ID)).toEqual({ ok: true, value: null })
    expect(requests).toEqual([
      {
        operationId: "cancelDeviceEnrollment",
        method: "DELETE",
        path: "/api/v1/device-enrollment/authorizations/p1",
      },
    ])
  })

  it("reports a confirmation the user declined in a native prompt", async () => {
    const transport = typedTransport({ kind: "declined" })
    expect(await EngineEnrollment.client(transport).confirm(PENDING_ID, FINGERPRINT)).toEqual({
      ok: false,
      code: "declined",
    })
  })
})

describe("EngineEnrollment typed replies", () => {
  it("reads the reply kind the operation expects", async () => {
    const client = EngineEnrollment.client(typedTransport({ kind: "status", enrollment: { state: "unenrolled" } }))
    expect(await client.status()).toEqual({ ok: true, value: { state: "unenrolled" } })
  })

  it("reads a refusal with its retry hint", async () => {
    const reply = { kind: "refused", refusal: { status: 503, code: "console_unavailable", retryAfterSeconds: 30 } }
    expect(await EngineEnrollment.client(typedTransport(reply)).status()).toEqual({
      ok: false,
      code: "console_unavailable",
      retryAfter: 30,
    })
  })

  it.each([
    ["a reply of another kind", { kind: "cancelled" }],
    ["an unexpected engine answer", { kind: "unexpected" }],
    ["an unknown kind", { kind: "something_new" }],
    ["a refusal with an unregistered code", { kind: "refused", refusal: { status: 409, code: "something_new" } }],
    ["a refusal with a success status", { kind: "refused", refusal: { status: 200, code: "internal_error" } }],
    ["a status with unknown fields", { kind: "status", enrollment: { state: "enrolled", machine: {} } }],
    ["a plain HTTP answer", { status: 200, body: "{}" }],
  ])("reports %s as an unexpected reply", async (_name, reply) => {
    expect(await EngineEnrollment.client(typedTransport(reply)).status()).toEqual({
      ok: false,
      code: "unexpected_reply",
    })
  })
})

describe("EngineEnrollment.messageFor", () => {
  it("has a fixed message for every code a client can see", () => {
    for (const code of [...EngineEnrollment.ErrorCode.options, ...EngineEnrollment.ClientErrorCode.options]) {
      expect(EngineEnrollment.messageFor(code).length).toBeGreaterThan(10)
    }
  })

  it("knows every enrolment refusal code the contract lists except the anchor codes", () => {
    const spec = JSON.parse(readFileSync(join(CONTRACT, "openapi.v1.json"), "utf8"))
    const listed = z
      .array(z.string())
      .parse(spec.paths[EngineEnrollment.PATH].get["x-ellmgate-error-codes"])
      .filter((code) => code !== "anchor_import_forbidden" && code !== "invalid_anchor")
    expect(listed.length).toBeGreaterThan(10)
    expect(listed.every((code) => EngineEnrollment.ErrorCode.safeParse(code).success)).toBe(true)
  })
})
