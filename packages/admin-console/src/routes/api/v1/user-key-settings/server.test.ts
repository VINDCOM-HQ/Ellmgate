import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test"
import type { EnrollmentUserKeyAdmin } from "@vindcom/platform-core/schemas/enrollment-user-key-admin"
import * as actualAuth from "#lib/server/auth.ts"

type Mode = EnrollmentUserKeyAdmin.EnrolledDeviceMode
type Poller = { replica: string; capabilities: string[]; lastSeenMs: number }

const TENANT = "a0000000-0000-1000-8000-000000000001"
const OWNER = "d0000000-0000-4000-8000-00000000000a"
const CSRF = "c".repeat(64)
const DEVICE_ASSERTION_CAPABILITIES = ["device-assertion-v1", "bot-delegation-v1"]
const REPORT_MODE_CAPABILITIES = [...DEVICE_ASSERTION_CAPABILITIES, "device-policy-report-v1"]

let mode: Mode
let isOwner: boolean
let passwordOk: boolean
let feedState: "confirmed" | "stale" | "never" | "unknown"
let pollers: Poller[] | null
const saved: Array<Record<string, unknown>> = []

mock.module("#lib/server/auth.ts", () => ({
  ...actualAuth,
  requireRole: async () => ({
    tenantId: TENANT,
    userId: "admin-subject",
    email: "a@example.test",
    roles: ["admin"],
    session: { csrfToken: CSRF },
  }),
}))
mock.module("#lib/server/enrollment/admin-actor.ts", () => ({
  resolveAdminActor: async () => ({
    userUuid: OWNER,
    auditId: OWNER,
    email: "o@example.test",
    authSource: "local",
    isOwner,
  }),
}))
mock.module("#lib/server/enrollment/rate-limits.ts", () => ({
  trustedClientAddress: () => "198.51.100.7",
  allowEnrollmentRequest: async () => true,
}))
mock.module("#lib/server/local-admin.ts", () => ({ LocalAdmin: { verifyCurrentPassword: async () => passwordOk } }))
mock.module("#lib/server/rate-limiters.ts", () => ({
  consumePasswordGrantAttempt: async () => true,
  appSignInAttempt: async () => ({ allowed: true }),
}))
mock.module("#lib/server/server-logger.ts", () => ({
  logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
}))
mock.module("#lib/server/identity-provider-store.ts", () => ({
  IdentityProviderStore: { readForGateway: async () => null },
}))
mock.module("#lib/server/enrollment/gateway-pollers.ts", () => ({
  DEVICE_ENFORCEMENT_CAPABILITY: "device-assertion-v1",
  REPORT_MODE_CAPABILITY: "device-policy-report-v1",
  readGatewayPollers: async () => pollers,
  allRecentPollersEnforce: (list: Poller[]) =>
    list.length > 0 && list.every((poller) => poller.capabilities.includes("device-assertion-v1")),
  allRecentPollersSupportReport: (list: Poller[]) =>
    list.length > 0 && list.every((poller) => poller.capabilities.includes("device-policy-report-v1")),
}))
mock.module("#lib/server/enrollment/gateway-feed-poll.ts", () => ({
  readGatewayFeedStatus: async () => ({ state: feedState, lastPollAt: null }),
}))
const policy = () => ({
  requireEnrolledDeviceMode: mode,
  userKeyCapDefault: 25,
  userKeyDormantDays: 90,
  attestationMaxAgeHours: 24,
})
mock.module("#lib/server/enrollment/user-key-policy.ts", () => ({ loadUserKeyPolicy: async () => policy() }))
mock.module("#lib/server/enrollment/user-key-admin.ts", () => ({
  updateUserKeySettings: async (input: {
    changes: Record<string, unknown>
    authorise: (before: ReturnType<typeof policy>) => Promise<void>
  }) => {
    await input.authorise(policy())
    saved.push(input.changes)
  },
}))

const settings = await import("./+server")

afterAll(() => mock.restore())

function put(body: Record<string, unknown>) {
  const request = new Request("https://console.example.com/api/v1/user-key-settings", {
    method: "PATCH",
    headers: { "content-type": "application/json", "x-csrf-token": CSRF },
    body: JSON.stringify(body),
  })
  return settings.PATCH({ request, params: {}, url: new URL(request.url) } as never)
}

async function code(response: Response): Promise<string | undefined> {
  return ((await response.json()) as { error: { code: string } }).error.code
}

beforeEach(() => {
  mode = "off"
  isOwner = true
  passwordOk = true
  feedState = "confirmed"
  pollers = [
    { replica: "0b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c2d", capabilities: REPORT_MODE_CAPABILITIES, lastSeenMs: Date.now() },
  ]
  saved.length = 0
})

describe("selecting report mode", () => {
  it("needs no step-up and stores the mode through the audited settings service", async () => {
    isOwner = false
    const response = await put({ requireEnrolledDeviceMode: "report" })
    expect(response.status).toBe(200)
    expect(saved).toEqual([{ requireEnrolledDeviceMode: "report" }])
  })

  it("is refused while a gateway seen in the last ten minutes lacks device-policy-report-v1", async () => {
    pollers = [
      {
        replica: "0b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c2d",
        capabilities: REPORT_MODE_CAPABILITIES,
        lastSeenMs: Date.now(),
      },
      {
        replica: "1b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c2d",
        capabilities: DEVICE_ASSERTION_CAPABILITIES,
        lastSeenMs: Date.now(),
      },
    ]
    const response = await put({ requireEnrolledDeviceMode: "report" })
    expect(response.status).toBe(409)
    expect(await code(response)).toBe("gateway_report_unconfirmed")
    pollers = [{ replica: "legacy:abc", capabilities: [], lastSeenMs: Date.now() }]
    expect(await code(await put({ requireEnrolledDeviceMode: "report" }))).toBe("gateway_report_unconfirmed")
    expect(saved).toEqual([])
  })

  it("is refused when the pollers are unknown or no gateway polled the feed recently", async () => {
    pollers = null
    expect(await code(await put({ requireEnrolledDeviceMode: "report" }))).toBe("gateway_report_unconfirmed")
    pollers = [
      {
        replica: "0b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c2d",
        capabilities: REPORT_MODE_CAPABILITIES,
        lastSeenMs: Date.now(),
      },
    ]
    for (const state of ["never", "stale", "unknown"] as const) {
      feedState = state
      expect(await code(await put({ requireEnrolledDeviceMode: "report" }))).toBe("gateway_report_unconfirmed")
    }
    expect(saved).toEqual([])
  })

  it("asks for nothing when report mode is already selected", async () => {
    mode = "report"
    pollers = null
    isOwner = false
    expect((await put({ requireEnrolledDeviceMode: "report" })).status).toBe(200)
  })
})

describe("moving up to enforce", () => {
  for (const from of ["off", "report"] as const) {
    it(`from ${from} needs the gateway enforcement confirmation but no step-up`, async () => {
      mode = from
      isOwner = false
      pollers = [{ replica: "legacy:abc", capabilities: [], lastSeenMs: Date.now() }]
      const refused = await put({ requireEnrolledDeviceMode: "enforce" })
      expect(refused.status).toBe(409)
      expect(await code(refused)).toBe("gateway_enforcement_unconfirmed")
      pollers = [
        {
          replica: "0b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c2d",
          capabilities: DEVICE_ASSERTION_CAPABILITIES,
          lastSeenMs: Date.now(),
        },
      ]
      expect((await put({ requireEnrolledDeviceMode: "enforce" })).status).toBe(200)
      expect(saved).toEqual([{ requireEnrolledDeviceMode: "enforce" }])
    })
  }

  it("refuses a boolean in place of the mode", async () => {
    mode = "report"
    expect((await put({ requireEnrolledDevice: true })).status).toBe(400)
    expect(saved).toEqual([])
  })
})

describe("moving down needs the owner's step-up", () => {
  const downgrades: Array<{ from: Mode; body: Record<string, unknown>; to: Mode }> = [
    { from: "enforce", body: { requireEnrolledDeviceMode: "report" }, to: "report" },
    { from: "enforce", body: { requireEnrolledDeviceMode: "off" }, to: "off" },
    { from: "report", body: { requireEnrolledDeviceMode: "off" }, to: "off" },
  ]

  for (const { from, body, to } of downgrades) {
    it(`${from} to ${to}`, async () => {
      mode = from
      isOwner = false
      expect((await put(body)).status).toBe(403)
      isOwner = true
      expect((await put(body)).status).toBe(400)
      passwordOk = false
      expect((await put({ ...body, password: "wrong" })).status).toBe(403)
      expect(saved).toEqual([])
      passwordOk = true
      expect((await put({ ...body, password: "right" })).status).toBe(200)
      expect(saved).toEqual([{ requireEnrolledDeviceMode: to }])
    })
  }

  it("enforce to report also needs every gateway to support report mode", async () => {
    mode = "enforce"
    pollers = [
      {
        replica: "0b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c2d",
        capabilities: DEVICE_ASSERTION_CAPABILITIES,
        lastSeenMs: Date.now(),
      },
    ]
    const response = await put({ requireEnrolledDeviceMode: "report", password: "right" })
    expect(response.status).toBe(409)
    expect(await code(response)).toBe("gateway_report_unconfirmed")
    expect(saved).toEqual([])
  })
})

describe("reading the settings", () => {
  it("returns the mode alone", async () => {
    mode = "report"
    const response = await settings.GET({
      request: new Request("https://console.example.com/api/v1/user-key-settings"),
    } as never)
    const body = (await response.json()) as { data: Record<string, unknown> }
    expect(body.data).toMatchObject({ requireEnrolledDeviceMode: "report" })
    expect(body.data).not.toHaveProperty("requireEnrolledDevice")
    expect(response.headers.get("cache-control")).toBe("no-store")
  })

  it("refuses a body naming a boolean next to the mode", async () => {
    expect((await put({ requireEnrolledDeviceMode: "enforce", requireEnrolledDevice: true })).status).toBe(400)
    expect(saved).toEqual([])
  })
})

describe("editing the attestation window", () => {
  it.each([0, 169, -1, 1.5, "24", null])("refuses %p hours with 400 before touching the settings", async (hours) => {
    expect((await put({ attestationMaxAgeHours: hours })).status).toBe(400)
    expect(saved).toEqual([])
  })

  it("narrows the window without a step-up", async () => {
    isOwner = false
    expect((await put({ attestationMaxAgeHours: 12 })).status).toBe(200)
    expect(saved).toEqual([{ attestationMaxAgeHours: 12 }])
  })

  it("keeps the same window without a step-up", async () => {
    isOwner = false
    expect((await put({ attestationMaxAgeHours: 24 })).status).toBe(200)
    expect(saved).toEqual([{ attestationMaxAgeHours: 24 }])
  })

  it("widens the window only with the owner's step-up", async () => {
    isOwner = false
    expect((await put({ attestationMaxAgeHours: 48 })).status).toBe(403)
    isOwner = true
    expect((await put({ attestationMaxAgeHours: 48 })).status).toBe(400)
    passwordOk = false
    expect((await put({ attestationMaxAgeHours: 48, password: "wrong" })).status).toBe(403)
    expect(saved).toEqual([])
    passwordOk = true
    expect((await put({ attestationMaxAgeHours: 168, password: "right" })).status).toBe(200)
    expect(saved).toEqual([{ attestationMaxAgeHours: 168 }])
  })
})
