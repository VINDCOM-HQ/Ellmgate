import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"

const TENANT = "a0000000-0000-4000-8000-000000000001"
const SUBJECT = "oidc-subject-1"

const state = {
  authenticated: true,
  suspendedAt: null as Date | null,
  refusal: null as Response | null,
  authPurposes: [] as string[],
  gatePurposes: [] as string[],
}

mock.module("#lib/server/enrollment/definitive-refusal.ts", () => ({
  requireAgentAuth: async (_request: Request, purpose: string) => {
    state.authPurposes.push(purpose)
    if (!state.authenticated) throw new ApiError(401, "Authentication failed")
    return { tenantId: TENANT, userId: SUBJECT, email: "member@corp.example", roles: [], session: null }
  },
}))

mock.module("#lib/server/agent-caller.ts", () => ({
  findAgentCallerUser: async () => ({
    id: "u-1",
    email: "member@corp.example",
    displayName: "Member",
    suspendedAt: state.suspendedAt,
  }),
}))

mock.module("#lib/server/enrollment/request-gate.ts", () => ({
  enrollmentGate: async (_request: Request, purpose: string) => {
    state.gatePurposes.push(purpose)
    return state.refusal
      ? { kind: "respond", response: state.refusal }
      : { kind: "continue", activation: null, userKey: null, responseHeaders: { "x-device-cert": "cert" } }
  },
}))

const { requireDeviceCaller } = await import("./device-caller")

function request(): Request {
  return new Request("https://console.example.test/api/v1/device/config", { headers: { authorization: "Bearer t" } })
}

describe("requireDeviceCaller", () => {
  beforeEach(() => {
    state.authenticated = true
    state.suspendedAt = null
    state.refusal = null
    state.authPurposes = []
    state.gatePurposes = []
  })

  it("authenticates, checks suspension and runs the enrolment gate for the purpose", async () => {
    const result = await requireDeviceCaller(request(), "config")
    expect(result.kind).toBe("continue")
    if (result.kind !== "continue") return
    expect(result.auth.tenantId).toBe(TENANT)
    expect(result.user?.id).toBe("u-1")
    expect(result.suspended).toBe(false)
    expect(result.enrollment.responseHeaders).toEqual({ "x-device-cert": "cert" })
    expect(state.authPurposes).toEqual(["config"])
    expect(state.gatePurposes).toEqual(["config"])
  })

  it("propagates the 401 and never reaches the gate", async () => {
    state.authenticated = false
    await expect(requireDeviceCaller(request(), "config")).rejects.toMatchObject({ status: 401 })
    expect(state.gatePurposes).toEqual([])
  })

  it("returns the gate's refusal response", async () => {
    state.refusal = Response.json({ code: "enrolled_device_required" }, { status: 403 })
    const result = await requireDeviceCaller(request(), "heartbeat")
    expect(result.kind).toBe("respond")
    if (result.kind !== "respond") return
    expect(result.response.status).toBe(403)
  })

  it("refuses a suspended caller with account_suspended before the gate", async () => {
    state.suspendedAt = new Date("2026-10-05T00:00:00Z")
    await expect(requireDeviceCaller(request(), "config")).rejects.toMatchObject({
      status: 403,
      code: "account_suspended",
    })
    expect(state.gatePurposes).toEqual([])
  })

  it("reports a suspended caller without gating when asked to", async () => {
    state.suspendedAt = new Date("2026-10-05T00:00:00Z")
    const result = await requireDeviceCaller(request(), "heartbeat", "report")
    expect(result.kind).toBe("continue")
    if (result.kind !== "continue") return
    expect(result.suspended).toBe(true)
    expect(result.enrollment.responseHeaders).toEqual({})
    expect(state.gatePurposes).toEqual([])
  })
})
