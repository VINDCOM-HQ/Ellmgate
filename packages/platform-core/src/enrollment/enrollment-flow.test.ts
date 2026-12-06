import { describe, expect, it } from "bun:test"
import { EngineEnrollment } from "@vindcom/platform-core/enrollment/engine-enrollment"
import { EnrollmentFlow } from "@vindcom/platform-core/enrollment/enrollment-flow"
import type { EnrollmentTarget } from "@vindcom/platform-core/enrollment/enrollment-target"

const TOKEN = "egt_3b7d2f64-0c1e-4a8b-9d5f-6e2a1c4b8f90.AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"
const LINK = `ellmgate://enroll?console=${encodeURIComponent("https://console.example.com")}#token=${TOKEN}`
const FINGERPRINT = "0123456789abcdef0123456789abcdef"
const PENDING_ID = "fedcba9876543210fedcba9876543210"

type Step = { readonly kind: string; readonly detail?: string }

function harness(options: {
  readonly host?: boolean
  readonly fingerprint?: boolean
  readonly prepared?: EngineEnrollment.Result<EngineEnrollment.Prepared>
  readonly confirmed?: EngineEnrollment.Result<EngineEnrollment.Confirmed>
  readonly restartFails?: boolean
}) {
  const steps: Step[] = []
  const prepared: EngineEnrollment.Result<EngineEnrollment.Prepared> = options.prepared ?? {
    ok: true,
    value: {
      flowId: PENDING_ID,
      expiresInSeconds: 600,
      enrollment: { state: "pending", consoleHost: "console.example.com", deploymentFingerprint: FINGERPRINT },
    },
  }
  const confirmed: EngineEnrollment.Result<EngineEnrollment.Confirmed> = options.confirmed ?? {
    ok: true,
    value: { enrollment: { state: "enrolled", consoleHost: "console.example.com" }, restartRequired: true },
  }
  const client: EngineEnrollment.Client = {
    status: async () => ({ ok: true, value: { state: "unenrolled" } }),
    prepare: async (target: EnrollmentTarget.Target) => {
      steps.push({ kind: "prepare", detail: target.kind })
      return prepared
    },
    confirm: async (flowId, fingerprint) => {
      steps.push({ kind: "confirm", detail: `${flowId}:${fingerprint}` })
      return confirmed
    },
    cancel: async (flowId) => {
      steps.push({ kind: "cancel", detail: flowId })
      return { ok: true, value: null }
    },
    unenroll: async () => ({ ok: true, value: { enrollment: { state: "unenrolled" }, consoleNotified: true } }),
  }
  const flow = EnrollmentFlow.create({
    client,
    prompts: {
      confirmHost: async (preview) => {
        steps.push({ kind: "host", detail: `${preview.host}|${preview.warnings.join(",")}` })
        return options.host ?? true
      },
      confirmFingerprint: async (prompt) => {
        steps.push({ kind: "fingerprint", detail: `${prompt.host}|${prompt.formatted}` })
        return options.fingerprint ?? true
      },
    },
    restart: async () => {
      steps.push({ kind: "restart" })
      if (options.restartFails) throw new Error("restart failed")
    },
  })
  return { flow, steps }
}

describe("EnrollmentFlow", () => {
  it("shows the host, prepares, shows the fingerprint, confirms and restarts in that order", async () => {
    const { flow, steps } = harness({})
    const outcome = await flow.run({ kind: "link", link: LINK })
    expect(outcome).toEqual({
      kind: "enrolled",
      status: { state: "enrolled", consoleHost: "console.example.com" },
      restartRequired: true,
      restarted: true,
    })
    expect(steps).toEqual([
      { kind: "host", detail: "console.example.com|" },
      { kind: "prepare", detail: "link" },
      { kind: "fingerprint", detail: "console.example.com|0123 4567 89ab cdef 0123 4567 89ab cdef" },
      { kind: "confirm", detail: `${PENDING_ID}:${FINGERPRINT}` },
      { kind: "restart" },
    ])
  })

  it("makes no network call when the user declines the host", async () => {
    const { flow, steps } = harness({ host: false })
    expect(await flow.run({ kind: "console", consoleUrl: "https://console.example.com", token: TOKEN })).toEqual({
      kind: "declined",
      stage: "host",
    })
    expect(steps.map((step) => step.kind)).toEqual(["host"])
  })

  it("never contacts the engine for an invalid link", async () => {
    const { flow, steps } = harness({})
    expect(await flow.run({ kind: "link", link: "ellmgate://enroll?console=x" })).toEqual({
      kind: "invalid",
      error: "invalid_link",
    })
    expect(steps).toEqual([])
  })

  it("cancels the pending enrolment when the user declines the fingerprint", async () => {
    const { flow, steps } = harness({ fingerprint: false })
    expect(await flow.run({ kind: "link", link: LINK })).toEqual({ kind: "declined", stage: "fingerprint" })
    expect(steps.map((step) => step.kind)).toEqual(["host", "prepare", "fingerprint", "cancel"])
  })

  it("stops with the engine's code when prepare is refused", async () => {
    const { flow, steps } = harness({ prepared: { ok: false, code: "console_unavailable", retryAfter: 9 } })
    expect(await flow.run({ kind: "link", link: LINK })).toEqual({
      kind: "failed",
      code: "console_unavailable",
      retryAfter: 9,
    })
    expect(steps.map((step) => step.kind)).toEqual(["host", "prepare"])
  })

  it("cancels and fails when the engine contacted a different host than the one confirmed", async () => {
    const { flow, steps } = harness({
      prepared: {
        ok: true,
        value: {
          flowId: PENDING_ID,
          expiresInSeconds: 600,
          enrollment: { state: "pending", consoleHost: "evil.example", deploymentFingerprint: FINGERPRINT },
        },
      },
    })
    expect(await flow.run({ kind: "link", link: LINK })).toEqual({ kind: "failed", code: "unexpected_reply" })
    expect(steps.map((step) => step.kind)).toEqual(["host", "prepare", "cancel"])
  })

  it("cancels and fails when prepare returns no fingerprint", async () => {
    const { flow, steps } = harness({
      prepared: {
        ok: true,
        value: {
          flowId: PENDING_ID,
          expiresInSeconds: 600,
          enrollment: { state: "pending", consoleHost: "console.example.com" },
        },
      },
    })
    expect(await flow.run({ kind: "link", link: LINK })).toEqual({ kind: "failed", code: "unexpected_reply" })
    expect(steps.map((step) => step.kind)).toEqual(["host", "prepare", "cancel"])
  })

  it("withdraws a pending enrolment the engine refused to confirm", async () => {
    const { flow, steps } = harness({ confirmed: { ok: false, code: "storage_unavailable" } })
    expect(await flow.run({ kind: "link", link: LINK })).toEqual({ kind: "failed", code: "storage_unavailable" })
    expect(steps.map((step) => step.kind)).toEqual(["host", "prepare", "fingerprint", "confirm", "cancel"])
  })

  it("treats a confirmation declined in a native prompt as a declined fingerprint without a second cancel", async () => {
    const { flow, steps } = harness({ confirmed: { ok: false, code: "declined" } })
    expect(await flow.run({ kind: "link", link: LINK })).toEqual({ kind: "declined", stage: "fingerprint" })
    expect(steps.map((step) => step.kind)).toEqual(["host", "prepare", "fingerprint", "confirm"])
  })

  it("does not restart when the engine does not need it and reports a failed restart", async () => {
    const quiet = harness({
      confirmed: { ok: true, value: { enrollment: { state: "enrolled" }, restartRequired: false } },
    })
    expect(await quiet.flow.run({ kind: "link", link: LINK })).toEqual({
      kind: "enrolled",
      status: { state: "enrolled" },
      restartRequired: false,
      restarted: false,
    })
    expect(quiet.steps.map((step) => step.kind)).not.toContain("restart")

    const broken = harness({ restartFails: true })
    const outcome = await broken.flow.run({ kind: "link", link: LINK })
    expect(outcome.kind === "enrolled" && outcome.restarted).toBe(false)
  })

  it("allows one enrolment prompt at a time", async () => {
    let release: (value: boolean) => void = () => undefined
    const client: EngineEnrollment.Client = {
      status: async () => ({ ok: true, value: { state: "unenrolled" } }),
      prepare: async () => ({ ok: false, code: "enrollment_refused" }),
      confirm: async () => ({ ok: false, code: "internal_error" }),
      cancel: async () => ({ ok: true, value: null }),
      unenroll: async () => ({ ok: true, value: { enrollment: { state: "unenrolled" }, consoleNotified: true } }),
    }
    const flow = EnrollmentFlow.create({
      client,
      prompts: {
        confirmHost: () =>
          new Promise<boolean>((resolve) => {
            release = resolve
          }),
        confirmFingerprint: async () => true,
      },
      restart: async () => undefined,
    })
    const first = flow.run({ kind: "link", link: LINK })
    expect(flow.active()).toBe(true)
    expect(await flow.run({ kind: "link", link: LINK })).toEqual({ kind: "busy" })
    release(false)
    expect(await first).toEqual({ kind: "declined", stage: "host" })
    expect(flow.active()).toBe(false)
  })
})
