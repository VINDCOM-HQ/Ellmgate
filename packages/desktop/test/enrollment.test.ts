import { describe, expect, it, mock } from "bun:test"
import { EngineEnrollment } from "@vindcom/platform-core/enrollment/engine-enrollment"
import type { EngineReply, EnrollmentRequest } from "../src/bindings"
import { tauriEnrollmentTransport, toTauriRequest } from "../src/enrollment/engine-transport"
import { createDesktopEnrollment, type Prompt } from "../src/enrollment/desktop-enrollment"
import { createLinkClaims, splitEnrollmentLinks, type ClaimStore } from "../src/enrollment/deep-link"
import { enrollmentErrorKey, enrollmentWarningKey, outcomeNotice, userKeySummary } from "../src/enrollment/messages"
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

const confirmed = (restartRequired: boolean): EngineReply => ({
  kind: "confirmed",
  confirmed: { enrollment: { state: "enrolled", consoleHost: "console.example.com" }, restartRequired },
})
const cancelled: EngineReply = { kind: "cancelled" }
const declinedReply: EngineReply = { kind: "declined" }

const prepared: EngineReply = {
  kind: "prepared",
  prepared: {
    flowId: PENDING_ID,
    expiresInSeconds: 600,
    enrollment: { state: "pending", consoleHost: "console.example.com", deploymentFingerprint: FINGERPRINT },
  },
}

function harness(options: { readonly hostAnswer?: boolean; readonly confirmed?: EngineReply } = {}) {
  const engine = fakeEngine({
    prepare_link: prepared,
    prepare_token: prepared,
    confirm: options.confirmed ?? confirmed(true),
    cancel: cancelled,
    status: { kind: "status", enrollment: { state: "enrolled", consoleHost: "console.example.com", source: "user" } },
    unenroll: { kind: "unenrolled", unenrolled: { enrollment: { state: "unenrolled" }, consoleNotified: true } },
  })
  const prompts: Prompt[] = []
  const events: string[] = []
  const enrollment = createDesktopEnrollment({
    invoke: engine.invoke,
    relaunch: async () => {
      events.push("relaunch")
    },
    endSession: async () => {
      events.push("end-session")
    },
    onPrompt: (prompt) => {
      if (!prompt) return
      prompts.push(prompt)
      queueMicrotask(() => enrollment.answer(options.hostAnswer ?? true))
    },
  })
  return { engine, prompts, events, enrollment }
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
  it("maps every engine request onto the Tauri command contract and never forwards a fingerprint", () => {
    expect(toTauriRequest({ operationId: "getDeviceEnrollment", method: "GET", path: PATH })).toEqual({
      kind: "status",
    })
    expect(toTauriRequest({ ...START, body: { link: LINK } })).toEqual({
      kind: "prepare_link",
      link: LINK,
    })
    expect(toTauriRequest({ ...START, body: { consoleUrl: CONSOLE, token: TOKEN } })).toEqual({
      kind: "prepare_token",
      consoleUrl: CONSOLE,
      token: TOKEN,
    })
    expect(
      toTauriRequest({
        operationId: "completeDeviceEnrollment",
        method: "POST",
        path: `${EngineEnrollment.flowPath(PENDING_ID)}/completion`,
        body: { deploymentFingerprint: FINGERPRINT },
      }),
    ).toEqual({ kind: "confirm", pendingId: PENDING_ID })
    expect(
      toTauriRequest({
        operationId: "cancelDeviceEnrollment",
        method: "DELETE",
        path: EngineEnrollment.flowPath(PENDING_ID),
      }),
    ).toEqual({
      kind: "cancel",
      pendingId: PENDING_ID,
    })
    expect(
      toTauriRequest({
        operationId: "removeDeviceEnrollment",
        method: "DELETE",
        path: EngineEnrollment.CREDENTIAL_PATH,
        query: { scope: "machine" },
      }),
    ).toEqual({
      kind: "unenroll",
      scope: "machine",
    })
  })
})

describe("Desktop enrolment", () => {
  it("shows the host in the webview, leaves the fingerprint to the native prompt, and relaunches", async () => {
    const { engine, prompts, events, enrollment } = harness()
    const outcome = await enrollment.enrol({ kind: "link", link: LINK })
    expect(outcome.kind).toBe("enrolled")
    expect(prompts.map((prompt) => prompt.kind)).toEqual(["host"])
    expect(prompts[0]?.preview.host).toBe("console.example.com")
    expect(engine.requests).toEqual([
      { kind: "prepare_link", link: LINK },
      { kind: "confirm", pendingId: PENDING_ID },
    ])
    expect(events).toEqual(["relaunch"])
  })

  it("does not contact the engine when the user declines the host", async () => {
    const { engine, events, enrollment } = harness({ hostAnswer: false })
    expect(await enrollment.enrol({ kind: "console", consoleUrl: CONSOLE, token: TOKEN })).toEqual({
      kind: "declined",
      stage: "host",
    })
    expect(engine.requests).toEqual([])
    expect(events).toEqual([])
  })

  it("reports a fingerprint declined in the native prompt without a second cancel", async () => {
    const { engine, events, enrollment } = harness({ confirmed: declinedReply })
    expect(await enrollment.enrol({ kind: "link", link: LINK })).toEqual({ kind: "declined", stage: "fingerprint" })
    expect(engine.requests.map((request) => request.kind)).toEqual(["prepare_link", "confirm"])
    expect(events).toEqual([])
  })

  it("does not relaunch when the engine already had the console configured", async () => {
    const { events, enrollment } = harness({
      confirmed: { kind: "confirmed", confirmed: { enrollment: { state: "enrolled" }, restartRequired: false } },
    })
    expect(await enrollment.enrol({ kind: "link", link: LINK })).toEqual({
      kind: "enrolled",
      status: { state: "enrolled" },
      restartRequired: false,
      restarted: false,
    })
    expect(events).toEqual([])
  })

  it("reports the engine refusal code and never its text", async () => {
    const { enrollment } = harness({
      confirmed: refusal(409, "no_pending_enrollment"),
    })
    expect(await enrollment.enrol({ kind: "link", link: LINK })).toEqual({
      kind: "failed",
      code: "no_pending_enrollment",
    })
  })

  it("shows the console's refusal of a used up, expired or capped enrolment token as its fixed message", async () => {
    const engine = fakeEngine({ prepare_link: refusal(422, "enrollment_refused") })
    const enrollment = createDesktopEnrollment({
      invoke: engine.invoke,
      relaunch: async () => undefined,
      endSession: async () => undefined,
      onPrompt: (prompt) => {
        if (prompt) queueMicrotask(() => enrollment.answer(true))
      },
    })
    const outcome = await enrollment.enrol({ kind: "link", link: LINK })
    expect(outcome).toEqual({ kind: "failed", code: "enrollment_refused" })
    const notice = outcomeNotice(outcome)
    expect(notice).toEqual({ tone: "error", key: "desktop.enrollment.error.enrollment_refused" })
    expect(messages[notice.key]).toBe("The admin console refused the enrolment token. Ask IT for a new one.")
  })

  it("ends the signed-in session after a user unenrolment but not after a refusal", async () => {
    const refusedEngine = fakeEngine({
      unenroll: refusal(403, "unenroll_forbidden"),
    })
    const refusedEvents: string[] = []
    const refused = createDesktopEnrollment({
      invoke: refusedEngine.invoke,
      relaunch: async () => undefined,
      endSession: async () => {
        refusedEvents.push("end-session")
      },
      onPrompt: () => undefined,
    })
    expect(await refused.unenroll("user")).toEqual({ ok: false, code: "unenroll_forbidden" })
    expect(refusedEvents).toEqual([])

    const allowed = harness()
    expect((await allowed.enrollment.unenroll("user")).ok).toBe(true)
    expect(allowed.events).toEqual(["end-session"])
  })

  it("runs the caller's before-restart step only after a confirmed enrolment", async () => {
    const confirmed = harness()
    const claimed: string[] = []
    await confirmed.enrollment.enrol(
      { kind: "link", link: LINK },
      {
        beforeRestart: async () => {
          claimed.push("claim")
          confirmed.events.push("claim")
        },
      },
    )
    expect(confirmed.events).toEqual(["claim", "relaunch"])

    const declined = harness({ confirmed: declinedReply })
    await declined.enrollment.enrol({ kind: "link", link: LINK }, { beforeRestart: async () => void claimed.push("x") })
    const unavailable = harness({
      confirmed: refusal(503, "console_unavailable"),
    })
    await unavailable.enrollment.enrol(
      { kind: "link", link: LINK },
      { beforeRestart: async () => void claimed.push("y") },
    )
    expect(claimed).toEqual(["claim"])
  })

  it("allows one enrolment prompt at a time", async () => {
    const engine = fakeEngine({ prepare_link: prepared })
    const pending: Array<(value: boolean) => void> = []
    const enrollment = createDesktopEnrollment({
      invoke: engine.invoke,
      relaunch: async () => undefined,
      endSession: async () => undefined,
      onPrompt: (prompt) => {
        if (prompt) pending.push((value) => enrollment.answer(value))
      },
    })
    const first = enrollment.enrol({ kind: "link", link: LINK })
    expect(await enrollment.enrol({ kind: "link", link: LINK })).toEqual({ kind: "busy" })
    pending[0]?.(false)
    expect(await first).toEqual({ kind: "declined", stage: "host" })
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

describe("createLinkClaims", () => {
  function store() {
    const data = new Map<string, unknown>()
    const claimStore: ClaimStore = {
      get: async (key) => data.get(key),
      set: async (key, value) => {
        data.set(key, value)
      },
      save: async () => undefined,
    }
    return { data, claimStore }
  }

  it("lets an enrolment link be processed only once, even after a relaunch, without storing the token", async () => {
    const { data, claimStore } = store()
    const first = createLinkClaims(claimStore)
    expect(await first.isClaimed(LINK)).toBe(false)
    expect(await first.claim(LINK)).toBe(true)
    expect(await first.isClaimed(LINK)).toBe(true)
    expect(await first.claim(LINK)).toBe(false)
    const afterRelaunch = createLinkClaims(claimStore)
    expect(await afterRelaunch.claim(LINK)).toBe(false)
    expect(await afterRelaunch.claim(`${LINK}x`)).toBe(true)
    expect(JSON.stringify([...data.values()])).not.toContain("egt_")
  })

  it("keeps a bounded number of claims", async () => {
    const { data, claimStore } = store()
    const claims = createLinkClaims(claimStore)
    for (const index of Array.from({ length: 80 }, (_, value) => value)) await claims.claim(`${LINK}${index}`)
    const stored = [...data.values()][0]
    expect(Array.isArray(stored) && stored.length).toBe(64)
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
    for (const warning of ["idn", "mixed_script", "insecure"] as const) {
      expect(enrollmentWarningKey(warning) in messages).toBe(true)
    }
  })

  it("turns every outcome into a fixed message that exists in the dictionary", () => {
    const notices = [
      outcomeNotice({ kind: "enrolled", status: { state: "enrolled" }, restartRequired: false, restarted: false }),
      outcomeNotice({ kind: "enrolled", status: { state: "enrolled" }, restartRequired: true, restarted: true }),
      outcomeNotice({ kind: "enrolled", status: { state: "enrolled" }, restartRequired: true, restarted: false }),
      outcomeNotice({ kind: "declined", stage: "fingerprint" }),
      outcomeNotice({ kind: "busy" }),
      outcomeNotice({ kind: "invalid", error: "invalid_link" }),
      outcomeNotice({ kind: "failed", code: "console_unavailable", retryAfter: 5 }),
    ]
    expect(notices.map((notice) => notice.tone)).toEqual([
      "success",
      "success",
      "success",
      "info",
      "info",
      "error",
      "error",
    ])
    expect(notices.map((notice) => notice.key).filter((key) => !(key in messages))).toEqual([])
  })
})

describe("enrolment status", () => {
  it("accepts the v1 status unchanged and refuses a status carrying fields outside the contract", async () => {
    const status = { state: "enrolled", consoleHost: "console.example.com", source: "mdm" } as const
    const enrollment = createDesktopEnrollment({
      invoke: fakeEngine({ status: { kind: "status", enrollment: status } }).invoke,
      relaunch: async () => undefined,
      endSession: async () => undefined,
      onPrompt: () => undefined,
    })
    expect(await enrollment.status()).toEqual({ ok: true, value: status })
    const outsideReply: EngineReply = JSON.parse(
      JSON.stringify({ kind: "status", enrollment: { ...status, machine: { deviceKey: "present" } } }),
    )
    const outside = createDesktopEnrollment({
      invoke: fakeEngine({ status: outsideReply }).invoke,
      relaunch: async () => undefined,
      endSession: async () => undefined,
      onPrompt: () => undefined,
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
