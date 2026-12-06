import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import z from "zod"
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
    [refusal(502, "config_unverified"), { kind: "blocked", reason: "generic" }],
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
