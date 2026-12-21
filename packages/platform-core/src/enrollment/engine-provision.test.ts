import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import z from "zod"
import { EngineRequestRefused } from "@ellmgate-ai/sdk/engine-http"
import { EngineProvision } from "@vindcom/platform-core/enrollment/engine-provision"

const CONTRACT = join(import.meta.dir, "..", "..", "..", "sdk")

const Exchange = z.object({
  operationId: z.enum(["applyProvisioning", "refreshProvisioning"]),
  request: z.object({ headers: z.record(z.string(), z.string()) }),
  response: z.object({ status: z.number().int(), body: z.unknown() }),
})

function exchange(name: string) {
  return Exchange.parse(JSON.parse(readFileSync(join(CONTRACT, "contract", "v1", "exchanges", name), "utf8")))
}

const result = (overrides: Record<string, unknown>) => ({
  licenseBlockedReason: null,
  approvedModelCount: 0,
  enabledProviderCount: 0,
  cached: false,
  ...overrides,
})

const ok = (body: unknown): EngineProvision.Answer => ({ status: 200, body: { data: body } })
const refusal = (status: number, code: string): EngineProvision.Answer => ({
  status,
  body: { error: { code, message: "engine text", status } },
})
const hostRefusal = (status: number, code: string, consoleHost: string): EngineProvision.Answer => ({
  status,
  body: { error: { code, message: "engine text", status, details: { consoleHost } } },
})

function recordingFetcher(answer: { status: number; body: unknown }) {
  const calls: Array<{ url: string; method: string; headers: Readonly<Record<string, string>>; body?: string }> = []
  const fetcher: EngineProvision.Fetcher = async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers, body: init.body })
    return { status: answer.status, text: async () => JSON.stringify(answer.body) }
  }
  return { fetcher, calls }
}

describe("EngineProvision.verdict", () => {
  const cases: ReadonlyArray<readonly [EngineProvision.Answer | null, EngineProvision.Verdict]> = [
    [ok(result({ approvedModelCount: 2 })), { kind: "ready", cached: false }],
    [ok(result({ cached: true })), { kind: "ready", cached: true }],
    [
      ok(result({ licenseBlockedReason: "license_not_activated", approvedModelCount: 3 })),
      { kind: "blocked", reason: "license_not_activated" },
    ],
    [ok(result({ licenseBlockedReason: "license_expired" })), { kind: "blocked", reason: "license_expired" }],
    [ok(result({ licenseBlockedReason: "license_suspended" })), { kind: "blocked", reason: "license_suspended" }],
    [ok(result({ licenseBlockedReason: "license_revoked" })), { kind: "blocked", reason: "license_revoked" }],
    [ok(result({ licenseBlockedReason: "Licence expired." })), { kind: "blocked", reason: "generic" }],
    [ok(result({ licenseBlocked: true })), { kind: "blocked", reason: "generic" }],
    [ok(result({ enabledProviderCount: 1 })), { kind: "blocked", reason: "no_models" }],
    [ok(result({ ok: false })), { kind: "blocked", reason: "generic" }],
    [ok(result({ errorMessage: "x", reason: "unreachable" })), { kind: "blocked", reason: "generic" }],
    [
      ok({ licenseBlockedReason: null, approvedModels: 1, enabledProviders: 1, cached: false }),
      { kind: "blocked", reason: "generic" },
    ],
    [ok({ unexpected: true }), { kind: "blocked", reason: "generic" }],
    [refusal(401, "not_signed_in"), { kind: "blocked", reason: "unauthenticated" }],
    [refusal(503, "console_unavailable"), { kind: "blocked", reason: "unreachable" }],
    [refusal(403, "enrollment_revoked"), { kind: "blocked", reason: "revoked" }],
    [refusal(403, "enrolled_device_required"), { kind: "blocked", reason: "enrolled_device_required" }],
    [refusal(502, "config_unverified"), { kind: "blocked", reason: "config_unverified" }],
    [refusal(409, "deployment_mismatch"), { kind: "blocked", reason: "other_deployment" }],
    [refusal(409, "device_not_recognised"), { kind: "blocked", reason: "device_not_recognised" }],
    [
      hostRefusal(409, "deployment_mismatch", "console.example.com"),
      { kind: "blocked", reason: "other_deployment", consoleHost: "console.example.com" },
    ],
    [hostRefusal(409, "device_not_recognised", "evil host/../x"), { kind: "blocked", reason: "device_not_recognised" }],
    [refusal(401, "unauthorized"), { kind: "blocked", reason: "unauthenticated" }],
    [refusal(401, "session_expired"), { kind: "blocked", reason: "unauthenticated" }],
    [refusal(409, "client_api_unsupported"), { kind: "blocked", reason: "update_required" }],
    [refusal(409, "engine_update_required"), { kind: "blocked", reason: "update_required" }],
    [refusal(500, "internal_error"), { kind: "blocked", reason: "generic" }],
    [
      { status: 401, body: { code: "unauthorized", message: "x" } },
      { kind: "blocked", reason: "generic" },
    ],
    [null, { kind: "blocked", reason: "generic" }],
  ]

  it.each(cases)("maps %j", (answer, verdict) => {
    expect(EngineProvision.verdict(answer)).toEqual(verdict)
  })

  it("asks IT to enrol the device when the organisation requires an enrolled device", () => {
    expect(EngineProvision.messageFor("enrolled_device_required")).toBe(
      "This organisation requires an enrolled device. Ask IT to enrol this device.",
    )
  })

  it("names the console a device is enrolled with when it belongs to another deployment", () => {
    expect(EngineProvision.messageFor("other_deployment", "localhost:5000")).toBe(
      "This device is enrolled with a different Ellmgate deployment (localhost:5000). Ask your IT administrator to re-enrol it for this organisation.",
    )
    expect(EngineProvision.messageFor("device_not_recognised", "localhost:5000")).toContain(
      "The admin console at localhost:5000 does not recognise this device's enrolment.",
    )
    expect(EngineProvision.messageFor("config_unverified", "localhost:5000")).toContain("from localhost:5000")
    expect(EngineProvision.messageFor("revoked", "localhost:5000")).toContain("with localhost:5000")
  })

  it("keeps a fixed message without a console and for reasons that never name one", () => {
    expect(EngineProvision.messageFor("other_deployment")).toBe(EngineProvision.MESSAGES.other_deployment)
    expect(EngineProvision.messageFor("generic", "localhost:5000")).toBe(EngineProvision.MESSAGES.generic)
  })

  it("has a fixed message for every blocked reason", () => {
    for (const reason of EngineProvision.BlockReason.options) {
      expect(EngineProvision.messageFor(reason).length).toBeGreaterThan(10)
    }
  })
})

describe("EngineProvision against the recorded v1 exchanges", () => {
  it.each([
    ["applyProvisioning.ok.json", { kind: "ready", cached: false }],
    ["applyProvisioning.license-expired.json", { kind: "blocked", reason: "license_expired" }],
    ["refreshProvisioning.unauthenticated.json", { kind: "blocked", reason: "unauthenticated" }],
  ] as const)("%s", async (name, verdict) => {
    const recorded = exchange(name)
    const { fetcher, calls } = recordingFetcher(recorded.response)
    const answer = await EngineProvision.request(
      fetcher,
      {
        baseUrl: "http://127.0.0.1:4096/",
        clientHeader: recorded.request.headers["x-ellmgate-client"] ?? "",
        headers: { Authorization: "Basic x" },
      },
      recorded.operationId,
    )
    expect(answer).toEqual({ status: recorded.response.status, body: recorded.response.body })
    expect(EngineProvision.verdict(answer)).toEqual(verdict)
    const spec = JSON.parse(readFileSync(join(CONTRACT, "openapi.v1.json"), "utf8"))
    const path = EngineProvision.PATHS[recorded.operationId]
    expect(spec.paths[path].post.operationId).toBe(recorded.operationId)
    expect(calls).toEqual([
      {
        url: `http://127.0.0.1:4096${path}`,
        method: "POST",
        headers: {
          Authorization: "Basic x",
          Accept: "application/json",
          "x-ellmgate-client": recorded.request.headers["x-ellmgate-client"] ?? "",
          "x-request-id": expect.stringMatching(
            /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
          ),
        },
        body: undefined,
      },
    ])
  })

  it("parses the recorded success body with the strict schema", () => {
    const body = z.object({ data: z.unknown() }).parse(exchange("applyProvisioning.ok.json").response.body)
    expect(EngineProvision.Result.safeParse(body.data).success).toBe(true)
  })

  it("records a refusal as a house error, never as a 200 result", () => {
    const refused = exchange("refreshProvisioning.unauthenticated.json").response
    expect(refused.status).toBe(401)
    expect(refused.body).toEqual({ error: { code: "not_signed_in", message: "Sign in to continue", status: 401 } })
  })
})

describe("EngineProvision.request", () => {
  it("applies by default", async () => {
    const { fetcher, calls } = recordingFetcher({ status: 200, body: { data: result({ approvedModelCount: 1 }) } })
    await EngineProvision.request(fetcher, {
      baseUrl: "http://127.0.0.1:4096",
      clientHeader: "desktop/0.1.0; api=1; rev=1",
    })
    expect(calls.map((call) => call.url)).toEqual(["http://127.0.0.1:4096/api/v1/provisioning/applications"])
  })

  it("keeps a refusal's status and envelope", async () => {
    const { fetcher } = recordingFetcher({
      status: 409,
      body: { error: { code: "engine_update_required", message: "x", status: 409 } },
    })
    const answer = await EngineProvision.request(fetcher, {
      baseUrl: "http://127.0.0.1:4096",
      clientHeader: "desktop/0.1.0; api=1; rev=1",
    })
    expect(EngineProvision.verdict(answer)).toEqual({ kind: "blocked", reason: "update_required" })
  })

  it("returns null when the engine cannot be reached or the client header is invalid", async () => {
    const down: EngineProvision.Fetcher = async () => {
      throw new Error("down")
    }
    expect(
      await EngineProvision.request(down, {
        baseUrl: "http://127.0.0.1:4096",
        clientHeader: "desktop/0.1.0; api=1; rev=1",
      }),
    ).toBeNull()
    const { fetcher, calls } = recordingFetcher({ status: 200, body: { data: result({ approvedModelCount: 1 }) } })
    expect(
      await EngineProvision.request(fetcher, { baseUrl: "http://127.0.0.1:4096", clientHeader: "desktop" }),
    ).toBeNull()
    expect(calls).toEqual([])
  })
})

describe("EngineProvision.attempt failure kinds", () => {
  const endpoint = { baseUrl: "http://127.0.0.1:4096", clientHeader: "desktop/0.1.0; api=1; rev=1" }

  const throwing =
    (thrown: unknown): EngineProvision.Fetcher =>
    async () => {
      throw thrown
    }

  const answering =
    (status: number, text: () => Promise<string>): EngineProvision.Fetcher =>
    async () => ({ status, text })

  const named = (name: string, message: string) => Object.assign(new Error(message), { name })

  it.each([
    [
      "guard_refused",
      throwing(new EngineRequestRefused("Desktop Engine requests cannot follow redirects.")),
      "EngineRequestRefused",
    ],
    ["transport_refused", throwing("using dangerous settings requires the dangerous-settings feature flag"), "string"],
    ["transport_refused", throwing(new TypeError("Load failed")), "TypeError"],
    ["timeout", throwing(new DOMException("The operation timed out.", "TimeoutError")), "TimeoutError"],
    ["aborted", throwing(named("AbortError", "aborted")), "AbortError"],
    ["unreadable_reply", answering(200, async () => Promise.reject(new TypeError("body"))), "TypeError"],
  ] as const)("records %s without the thrown text", async (kind, fetcher, errorName) => {
    const outcome = await EngineProvision.attempt(fetcher, endpoint)
    expect(outcome.answer).toBeNull()
    expect(outcome.failure).toEqual({ kind, errorName, status: null, code: null })
    expect(EngineProvision.verdict(outcome.answer)).toEqual({ kind: "blocked", reason: "generic" })
    expect(EngineProvision.describeFailure(outcome.failure ?? fail())).toBe(`${kind} (${errorName})`)
  })

  it("records a sync throw from the transport as a transport refusal", async () => {
    const fetcher = (() => {
      throw new RangeError("sync")
    }) as unknown as EngineProvision.Fetcher
    const outcome = await EngineProvision.attempt(fetcher, endpoint)
    expect(outcome.failure).toEqual({ kind: "transport_refused", errorName: "RangeError", status: null, code: null })
  })

  it("never copies an unsafe error name", async () => {
    const outcome = await EngineProvision.attempt(throwing(named("Bearer abc.def", "x")), endpoint)
    expect(outcome.failure?.errorName).toBe("Error")
  })

  it("records an invalid client header as a bad request without calling the engine", async () => {
    const { fetcher, calls } = recordingFetcher({ status: 200, body: { data: result({ approvedModelCount: 1 }) } })
    const outcome = await EngineProvision.attempt(fetcher, { ...endpoint, clientHeader: "desktop" })
    expect(outcome.failure?.kind).toBe("bad_request")
    expect(calls).toEqual([])
  })

  it("records a 200 reply that is not the v1 result as a bad reply", async () => {
    const outcome = await EngineProvision.attempt(
      answering(200, async () => "<html>secret page</html>"),
      endpoint,
    )
    expect(outcome.answer).toEqual({ status: 200, body: undefined })
    expect(outcome.failure).toEqual({ kind: "bad_reply", errorName: null, status: 200, code: null })
    expect(EngineProvision.failureCode(outcome.failure ?? fail())).toBe("bad_reply")
  })

  it("records an unmapped refusal with its status and engine code only", async () => {
    const body = { error: { code: "engine_state_unexpected", message: "token abc", status: 502 } }
    const outcome = await EngineProvision.attempt(
      answering(502, async () => JSON.stringify(body)),
      endpoint,
    )
    expect(outcome.failure).toEqual({
      kind: "unexpected_status",
      errorName: null,
      status: 502,
      code: "engine_state_unexpected",
    })
    expect(EngineProvision.describeFailure(outcome.failure ?? fail())).toBe("unexpected_status:502:engine_state_unexpected")
  })

  it("records a status without a house error as its status only", async () => {
    const outcome = await EngineProvision.attempt(
      answering(404, async () => "Not Found"),
      endpoint,
    )
    expect(EngineProvision.failureCode(outcome.failure ?? fail())).toBe("unexpected_status:404")
  })

  it("records nothing for a ready reply or a mapped refusal", async () => {
    const ready = recordingFetcher({ status: 200, body: { data: result({ approvedModelCount: 1 }) } })
    expect((await EngineProvision.attempt(ready.fetcher, endpoint)).failure).toBeNull()
    const refused = recordingFetcher(refusal(401, "not_signed_in"))
    expect((await EngineProvision.attempt(refused.fetcher, endpoint)).failure).toBeNull()
  })
})

function fail(): never {
  throw new Error("expected a failure")
}
