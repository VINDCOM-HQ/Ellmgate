import { describe, expect, it, mock } from "bun:test"
import { EngineEnrollment } from "@vindcom/platform-core/enrollment/engine-enrollment"
import type { EngineReply, EnrollmentRequest } from "../src/bindings"
import { tauriEnrollmentTransport, toTauriRequest } from "../src/enrollment/engine-transport"
import { createDesktopEnrollment } from "../src/enrollment/desktop-enrollment"
import { splitEnrollmentLinks } from "../src/enrollment/deep-link"
import { ADMINISTRATOR_REQUIRED_NOTICE, enrollmentErrorKey, userKeySummary } from "../src/enrollment/messages"
import { messages } from "../src/l10n/messages/en"

const TOKEN = "egt_3b7d2f64-0c1e-4a8b-9d5f-6e2a1c4b8f90.AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"
const CONSOLE = "https://console.example.com"
const LINK = `ellmgate://enroll?console=${encodeURIComponent(CONSOLE)}#token=${TOKEN}`
const FINGERPRINT = "0123456789abcdef0123456789abcdef"
const PENDING_ID = "fedcba9876543210fedcba9876543210"
const PATH = EngineEnrollment.PATH
const START = {
  operationId: "startDeviceEnrollment",
  method: "POST",
  path: EngineEnrollment.AUTHORIZATIONS_PATH,
} as const

const refusal = (status: number, code: string): EngineReply => ({ kind: "refused", refusal: { status, code } })
const OTHER_REQUESTS: readonly EngineEnrollment.Request[] = [
  { ...START, body: { link: LINK } },
  { ...START, body: { consoleUrl: CONSOLE, token: TOKEN } },
  {
    operationId: "completeDeviceEnrollment",
    method: "POST",
    path: `${EngineEnrollment.flowPath(PENDING_ID)}/completion`,
    body: { deploymentFingerprint: FINGERPRINT },
  },
  { operationId: "cancelDeviceEnrollment", method: "DELETE", path: EngineEnrollment.flowPath(PENDING_ID) },
  {
    operationId: "removeDeviceEnrollment",
    method: "DELETE",
    path: EngineEnrollment.CREDENTIAL_PATH,
    query: { scope: "machine" },
  },
]

function fakeEngine(replies: Partial<Record<EnrollmentRequest["kind"], EngineReply>>) {
  const requests: EnrollmentRequest[] = []
  const invoke = async (request: EnrollmentRequest): Promise<EngineReply> => {
    requests.push(request)
    const reply = replies[request.kind]
    if (!reply) throw new Error(`unexpected ${request.kind}`)
    return reply
  }
  return { requests, invoke }
}

describe("tauriEnrollmentTransport", () => {
  it("relays the typed engine reply unchanged", async () => {
    const invoked: unknown[] = []
    const transport = tauriEnrollmentTransport(async (request) => {
      invoked.push(request)
      return refusal(409, "no_pending_enrollment")
    })
    const reply = await transport({ operationId: "getDeviceEnrollment", method: "GET", path: PATH })
    expect(reply).toEqual({ kind: "refused", refusal: { status: 409, code: "no_pending_enrollment" } })
    expect(EngineEnrollment.Reply.safeParse(reply).success).toBe(true)
    expect(invoked).toEqual([{ kind: "status" }])
  })
})

describe("toTauriRequest", () => {
  it("maps only the status read onto the Tauri command and never forwards enrolment or unenrolment", () => {
    expect(toTauriRequest({ operationId: "getDeviceEnrollment", method: "GET", path: PATH })).toEqual({
      kind: "status",
    })
    for (const request of OTHER_REQUESTS) expect(toTauriRequest(request), request.operationId).toBeNull()
  })

  it("answers every other request without invoking the Tauri command", async () => {
    const engine = fakeEngine({})
    const transport = tauriEnrollmentTransport(engine.invoke)
    for (const request of OTHER_REQUESTS) {
      expect(await transport(request), request.operationId).toEqual({ kind: "unexpected" })
    }
    expect(engine.requests).toEqual([])
    const client = EngineEnrollment.client(transport)
    expect(await client.unenroll("machine")).toEqual({ ok: false, code: "unexpected_reply" })
    expect(await client.prepare({ kind: "token", consoleUrl: CONSOLE, token: TOKEN })).toEqual({
      ok: false,
      code: "unexpected_reply",
    })
    expect(engine.requests).toEqual([])
  })
})

describe("splitEnrollmentLinks", () => {
  it("routes enrolment links, in any letter case, away from the shared deep link queue", () => {
    const upper = `ELLMGATE://Enroll?console=${encodeURIComponent(CONSOLE)}#token=${TOKEN}`
    expect(
      splitEnrollmentLinks([LINK, upper, "ellmgate://enroll", "ellmgate://open-project?directory=/a", "not a url"]),
    ).toEqual({
      enrollment: [LINK, upper, "ellmgate://enroll"],
      other: ["ellmgate://open-project?directory=/a", "not a url"],
    })
  })
})

describe("endCurrentSession", () => {
  it("asks the desktop shell to sign out, which tells the engine and forgets the stored sign-in", async () => {
    const calls: unknown[] = []
    mock.module("../src/bindings", () => ({
      commands: {
        signOut: async (reason: unknown) => {
          calls.push(reason)
          return null
        },
      },
    }))
    const { endCurrentSession } = await import("../src/enterprise-session")
    await endCurrentSession()
    expect(calls).toEqual([null])
  })

  it("still finishes when the sign-out fails", async () => {
    mock.module("../src/bindings", () => ({
      commands: {
        signOut: async () => {
          throw "engine_unavailable"
        },
      },
    }))
    const { endCurrentSession } = await import("../src/enterprise-session")
    await expect(endCurrentSession()).resolves.toBeUndefined()
  })
})

describe("enrolment messages", () => {
  it("has a fixed English message for every code the engine or client can report", () => {
    const codes = [...EngineEnrollment.ErrorCode.options, ...EngineEnrollment.ClientErrorCode.options]
    expect(codes.filter((code) => !(enrollmentErrorKey(code) in messages))).toEqual([])
  })

  it("tells a person that enrolment and unenrolment need their IT administrator", () => {
    const enrol = "Enrolment needs administrator rights. Ask your IT administrator to enrol this device."
    expect(ADMINISTRATOR_REQUIRED_NOTICE).toEqual({ tone: "error", key: "desktop.enrollment.adminRequired" })
    expect(messages[ADMINISTRATOR_REQUIRED_NOTICE.key]).toBe(enrol)
    expect(messages[enrollmentErrorKey("elevation_required")]).toBe(enrol)
    expect(messages[enrollmentErrorKey("unenroll_forbidden")]).toBe(
      "Unenrolling this device needs administrator rights. Ask your IT administrator.",
    )
    expect(messages["desktop.enrollment.firstRun.body"]).toContain("Ask your IT administrator to enrol this device.")
  })
})

describe("Desktop enrolment", () => {
  it("only reads the enrolment status and offers no way to enrol or unenrol", async () => {
    const engine = fakeEngine({ status: { kind: "status", enrollment: { state: "unenrolled" } } })
    const enrollment = createDesktopEnrollment({ invoke: engine.invoke })
    expect(Object.keys(enrollment)).toEqual(["status"])
    expect(await enrollment.status()).toEqual({ ok: true, value: { state: "unenrolled" } })
    expect(engine.requests).toEqual([{ kind: "status" }])
  })

  it("keeps the enrolment form and unenrol action out of every Desktop screen", async () => {
    const sources = await Promise.all(
      ["enrollment/enrollment-settings.tsx", "enterprise-sign-in-screen.tsx", "shell/deep-link-listener.ts"].map(
        (file) => Bun.file(new URL(`../src/${file}`, import.meta.url)).text(),
      ),
    )
    for (const source of sources) {
      expect(source).not.toContain("EnrollmentForm")
      expect(source).not.toContain("unenroll(")
      expect(source).not.toContain("runEnrollment")
    }
  })
})

describe("enrolment status", () => {
  it("accepts the v1 status unchanged and refuses a status carrying fields outside the contract", async () => {
    const status = { state: "enrolled", consoleHost: "console.example.com", source: "mdm" } as const
    const enrollment = createDesktopEnrollment({
      invoke: fakeEngine({ status: { kind: "status", enrollment: status } }).invoke,
    })
    expect(await enrollment.status()).toEqual({ ok: true, value: status })
    const outsideReply: EngineReply = JSON.parse(
      JSON.stringify({ kind: "status", enrollment: { ...status, machine: { deviceKey: "present" } } }),
    )
    const outside = createDesktopEnrollment({
      invoke: fakeEngine({ status: outsideReply }).invoke,
    })
    expect(await outside.status()).toEqual({ ok: false, code: "unexpected_reply" })
  })
})

describe("device key summary", () => {
  it("describes every user key state with a fixed message and a semantic tone", () => {
    const states: ReadonlyArray<EngineEnrollment.Status["userKey"]> = [
      { state: "active", binding: "machine_attested", attestedAgeSeconds: 150 },
      { state: "active", binding: "machine_attested" },
      { state: "active", binding: "asserted" },
      { state: "none" },
      { state: "blocked" },
      { state: "cap_reached" },
    ]
    const summaries = states.map(userKeySummary)
    expect(summaries.map((summary) => summary?.key)).toEqual([
      "desktop.enrollment.userKey.machineAttested",
      "desktop.enrollment.userKey.machineAttested",
      "desktop.enrollment.userKey.asserted",
      "desktop.enrollment.userKey.none",
      "desktop.enrollment.userKey.blocked",
      "desktop.enrollment.userKey.capReached",
    ])
    expect(summaries[0]?.attestedMinutes).toBe(2)
    expect(summaries[1]?.attestedMinutes).toBeUndefined()
    expect(summaries.map((summary) => summary?.key).filter((key) => key && !(key in messages))).toEqual([])
    expect("desktop.enrollment.field.deviceKey" in messages).toBe(true)
    expect("desktop.enrollment.userKey.attested" in messages).toBe(true)
    expect(summaries.every((summary) => summary?.tone.startsWith("text-"))).toBe(true)
    expect(userKeySummary(undefined)).toBeNull()
  })
})
