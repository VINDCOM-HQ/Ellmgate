import { EngineEnrollment } from "@vindcom/platform-core/enrollment/engine-enrollment"
import { EngineSignInSettings } from "@vindcom/platform-core/auth/engine-sign-in-settings"
import { describe, expect, it } from "bun:test"
import type { AgentConnection } from "../panel/agent-server"
import {
  ENROLMENT_NEEDS_ADMINISTRATOR,
  connectionTransport,
  createVsCodeEnrollment,
  describeStatus,
  isEnrolmentUri,
  signInSettingsTransport,
  type EngineFetch,
} from "./enrollment-core"

const FINGERPRINT = "0123456789abcdef0123456789abcdef"
const PENDING_ID = "fedcba9876543210fedcba9876543210"
const connection: AgentConnection = { baseUrl: "http://127.0.0.1:4096", authHeader: "Basic abc", directory: "/w" }

type Call = { url: string; method: string; headers: Record<string, string>; body?: string }

function engine(replies: Record<string, { status: number; body: unknown }>) {
  const calls: Call[] = []
  const replyByKey = new Map(Object.entries(replies))
  const request: EngineFetch = async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers, body: init.body })
    const key = `${init.method} ${new URL(url).pathname}`
    const reply = replyByKey.get(key)
    if (!reply) throw new Error(`unexpected ${key}`)
    return { status: reply.status, body: new Response(JSON.stringify(reply.body)).body }
  }
  return { calls, request }
}

const STATUS = "/api/v1/device-enrollment"
const CREDENTIAL = `${STATUS}/credential`

describe("connectionTransport", () => {
  it("calls the engine enrolment endpoint over the authenticated local connection without a browser origin", async () => {
    const completion = `${EngineEnrollment.flowPath(PENDING_ID)}/completion`
    const { calls, request } = engine({
      [`GET ${STATUS}`]: { status: 200, body: { data: { state: "unenrolled" } } },
      [`DELETE ${CREDENTIAL}`]: {
        status: 200,
        body: { data: { enrollment: { state: "unenrolled" }, consoleNotified: false } },
      },
      [`POST ${completion}`]: {
        status: 200,
        body: { data: { enrollment: { state: "enrolled" }, restartRequired: false } },
      },
    })
    const transport = connectionTransport(async () => connection, request)
    await transport({ operationId: "getDeviceEnrollment", method: "GET", path: EngineEnrollment.PATH })
    await transport({
      operationId: "removeDeviceEnrollment",
      method: "DELETE",
      path: EngineEnrollment.CREDENTIAL_PATH,
      query: { scope: "user" },
    })
    await transport({
      operationId: "completeDeviceEnrollment",
      method: "POST",
      path: completion,
      body: { deploymentFingerprint: FINGERPRINT },
    })
    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      "GET http://127.0.0.1:4096/api/v1/device-enrollment",
      "DELETE http://127.0.0.1:4096/api/v1/device-enrollment/credential?scope=user",
      `POST http://127.0.0.1:4096/api/v1/device-enrollment/authorizations/${PENDING_ID}/completion`,
    ])
    expect(calls.every((call) => call.headers.Authorization === "Basic abc")).toBe(true)
    expect(
      calls.every((call) => /^vscode\/[A-Za-z0-9.+-]+; api=1; rev=1$/.test(call.headers["x-ellmgate-client"] ?? "")),
    ).toBe(true)
    expect(calls.some((call) => "Origin" in call.headers)).toBe(false)
    expect(calls[2]?.headers["Content-Type"]).toBe("application/json")
  })
})

describe("connectionTransport timeout", () => {
  it("gives up on an enrolment request the engine never answers", async () => {
    const hanging: EngineFetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(new Error("aborted")))
      })
    const status = EngineEnrollment.client(connectionTransport(async () => connection, hanging, 20)).status()
    expect(await status.catch(() => "rejected")).not.toEqual({ ok: true })
  })
})

describe("signInSettingsTransport", () => {
  const hanging: EngineFetch = (_url, init) =>
    new Promise((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(new Error("aborted")))
    })

  it("gives up on an engine that never answers, so the panel can explain it", async () => {
    const transport = signInSettingsTransport(async () => connection, hanging, 20)
    const result = await EngineSignInSettings.fetch(transport, { allowLoopbackHttp: true })
    expect(result).toEqual({ ok: false, code: "engine_unreachable" })
  })

  it("sends no abort signal when no timeout is given", async () => {
    const seen: Array<AbortSignal | undefined> = []
    const request: EngineFetch = async (_url, init) => {
      seen.push(init.signal)
      return {
        status: 403,
        body: new Response(JSON.stringify({ error: { code: "enrolled_device_required", message: "x", status: 403 } }))
          .body,
      }
    }
    const result = await EngineSignInSettings.fetch(
      signInSettingsTransport(async () => connection, request),
      {
        allowLoopbackHttp: true,
      },
    )
    expect(result).toEqual({ ok: false, code: "enrolled_device_required" })
    expect(seen).toEqual([undefined])
  })
})

describe("VS Code enrolment", () => {
  it("only reads the enrolment status and offers no way to enrol or unenrol", async () => {
    const { calls, request } = engine({
      [`GET ${STATUS}`]: { status: 200, body: { data: { state: "unenrolled" } } },
    })
    const enrollment = createVsCodeEnrollment({ connection: async () => connection, request })
    expect(Object.keys(enrollment)).toEqual(["status"])
    expect(await enrollment.status()).toEqual({ ok: true, value: { state: "unenrolled" } })
    expect(calls.map((call) => call.method)).toEqual(["GET"])
  })

  it("caps the engine reply while reading it", async () => {
    const enrollment = createVsCodeEnrollment({
      connection: async () => connection,
      request: async () => ({ status: 200, body: new Response("x".repeat(70 * 1024)).body }),
    })
    expect(await enrollment.status()).toEqual({ ok: false, code: "engine_unreachable" })
  })

  it("reports an engine that cannot be started as unreachable", async () => {
    const enrollment = createVsCodeEnrollment({
      connection: async () => {
        throw new Error("no engine")
      },
      request: engine({}).request,
    })
    expect(await enrollment.status()).toEqual({ ok: false, code: "engine_unreachable" })
  })
})

describe("enrolment links", () => {
  it("recognises the enrolment link path and nothing else", () => {
    expect(isEnrolmentUri("/enroll")).toBe(true)
    expect(isEnrolmentUri("/open")).toBe(false)
    expect(isEnrolmentUri("/enroll/extra")).toBe(false)
    expect(isEnrolmentUri("")).toBe(false)
  })

  it("refuses with guidance to ask an IT administrator", () => {
    expect(ENROLMENT_NEEDS_ADMINISTRATOR).toBe(
      "Enrolment needs administrator rights. Ask your IT administrator to enrol this device.",
    )
  })
})

describe("engine status shape", () => {
  it("accepts the v1 status and refuses one that still carries a machine block", async () => {
    const machine = {
      deviceKey: "absent",
      attestation: { state: "none" },
      userKeys: "absent",
    } as const
    const status = { state: "enrolled", consoleHost: "console.example.com", source: "mdm", machine } as const
    const make = (body: unknown) =>
      createVsCodeEnrollment({
        connection: async () => connection,
        request: engine({ [`GET ${STATUS}`]: { status: 200, body: { data: body } } }).request,
      })
    const plain = { state: "enrolled", consoleHost: "console.example.com", source: "mdm" } as const
    expect(await make(plain).status()).toEqual({ ok: true, value: plain })
    expect((await make(status).status()).ok).toBe(false)
  })
})

describe("describeStatus", () => {
  it("lists fixed labels and engine-validated values only", () => {
    expect(
      describeStatus({
        state: "enrolled",
        consoleHost: "console.example.com",
        deploymentFingerprint: FINGERPRINT,
        source: "mdm",
        enrolledAt: "2026-10-17T00:00:00Z",
      }),
    ).toEqual([
      "Status: Enrolled",
      "Admin console: console.example.com",
      "Deployment fingerprint: 0123 4567 89ab cdef 0123 4567 89ab cdef",
      "Enrolled by: Your organisation (managed)",
      "Enrolled at: 2026-10-17T00:00:00Z",
    ])
    expect(describeStatus({ state: "unenrolled" })).toEqual(["Status: Not enrolled"])
  })

  it("describes the per-user device key with fixed text", () => {
    const line = (userKey: NonNullable<Parameters<typeof describeStatus>[0]["userKey"]>) =>
      describeStatus({ state: "enrolled", userKey }).at(-1)
    expect(line({ state: "active", binding: "machine_attested", attestedAgeSeconds: 130 })).toBe(
      "Device key: Machine-attested (attested 2 min ago)",
    )
    expect(line({ state: "active", binding: "machine_attested" })).toBe("Device key: Machine-attested")
    expect(line({ state: "active", binding: "asserted" })).toBe(
      "Device key: Asserted (not proof of an enrolled device)",
    )
    expect(line({ state: "none" })).toBe("Device key: Not registered yet")
    expect(line({ state: "blocked" })).toBe("Device key: Access to this device was removed")
    expect(line({ state: "cap_reached" })).toBe("Device key: This device has reached its user limit")
  })
})
