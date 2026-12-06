import { afterAll, afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test"
import { activationFixtureResponse } from "./activation-contract-fixtures/read-fixture"
import { CLEARING_VERIFY_REASONS, SUSPENDING_VERIFY_REASONS } from "./license-stored-verification"

const TENANT = "11111111-2222-4333-8444-555555555555"
const ACTIVATION_URL = "https://activation.example.com"
const LICENSE_KEY = "IRB-ENTERPRISE-STORED-KEY"
const TENANT_API_KEY = "ellmgate_stored_tenant_key"

type LogLine = { level: string; message: string; fields: Record<string, unknown> }
type Recorded = { url: string; method: string; body: string; authorization: string | null }

const effects: string[] = []
const applied: Array<Record<string, unknown>> = []
const logs: LogLine[] = []
const requests: Recorded[] = []
const routes = new Map<string, () => Response>()
const sealState = { storedLicenseKey: LICENSE_KEY }

function log(level: string) {
  return (message: string, fields: Record<string, unknown> = {}) => {
    logs.push({ level, message, fields })
  }
}

mock.module("#db", () => ({
  db: () => ({
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => [{ id: TENANT, name: "Acme", tenantApiKeyEnc: "sealed-api", licenseKeyEnc: "sealed-key" }],
        }),
      }),
    }),
  }),
}))

mock.module("#lib/server/tenant-credential-seal.ts", () => ({
  openTenantCredential: async (_ciphertext: string, context: { field: string }) =>
    context.field === "license_key" ? sealState.storedLicenseKey : TENANT_API_KEY,
}))

mock.module("#lib/server/license-activation-state.ts", () => ({
  applyActivationServerLicenseState: async (tenantId: string, data: Record<string, unknown>) => {
    effects.push("apply")
    applied.push({ tenantId, ...data })
  },
  clearStoredLicenseState: async () => {
    effects.push("clear")
  },
  markStoredLicenseSuspended: async () => {
    effects.push("suspend")
  },
}))

mock.module("#lib/server/server-logger.ts", () => ({
  logger: { debug: log("debug"), info: log("info"), warn: log("warn"), error: log("error") },
}))

const savedActivationUrl = process.env.ACTIVATION_SERVER_URL
process.env.ACTIVATION_SERVER_URL = ACTIVATION_URL

const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
  const url = String(input)
  requests.push({
    url,
    method: init?.method ?? "GET",
    body: typeof init?.body === "string" ? init.body : "",
    authorization: new Headers(init?.headers).get("authorization"),
  })
  const respond = routes.get(new URL(url).pathname)
  return respond ? respond() : Response.json({ error: "Not found" }, { status: 404 })
})

const { syncStoredLicenceStatus, verifyStoredTenantLicenseOnStartup } = await import("./license-sync")
const { getEffectiveLicenseState } = await import("./license-enforcement")

async function currentRevision(): Promise<string> {
  return (await getEffectiveLicenseState(TENANT)).revision
}

function verifyReturns(data: Record<string, unknown>) {
  routes.set("/api/v1/license/verify", () => Response.json({ data }))
}

beforeEach(() => {
  routes.clear()
  routes.set("/api/v1/license/verify", () => activationFixtureResponse("verify.json"))
  routes.set("/api/v1/license/status", () => activationFixtureResponse("status.json"))
})

afterEach(() => {
  sealState.storedLicenseKey = LICENSE_KEY
  effects.length = 0
  applied.length = 0
  logs.length = 0
  requests.length = 0
})

afterAll(() => {
  fetchSpy.mockRestore()
  if (savedActivationUrl === undefined) delete process.env.ACTIVATION_SERVER_URL
  else process.env.ACTIVATION_SERVER_URL = savedActivationUrl
  mock.restore()
})

describe("verifyStoredTenantLicenseOnStartup", () => {
  it("applies status.json after a valid verify, reading GET /status with the tenant Bearer and no body", async () => {
    expect(await verifyStoredTenantLicenseOnStartup(TENANT)).toBe(true)
    expect(effects).toEqual(["apply"])
    expect(applied[0]).toMatchObject({ tenantId: TENANT, tier: "enterprise", status: "active" })
    const status = requests.find((request) => request.url.endsWith("/api/v1/license/status"))
    expect(status?.method).toBe("GET")
    expect(status?.body).toBe("")
    expect(status?.authorization).toBe(`Bearer ${TENANT_API_KEY}`)
  })

  const reasonTable: Array<[string, "clear" | "suspend"]> = [
    ...CLEARING_VERIFY_REASONS.map((reason): [string, "clear"] => [reason, "clear"]),
    ...SUSPENDING_VERIFY_REASONS.map((reason): [string, "suspend"] => [reason, "suspend"]),
  ]

  it.each(reasonTable)("verify reason %s -> %s", async (reason, expected) => {
    verifyReturns({ valid: false, reason })
    expect(await verifyStoredTenantLicenseOnStartup(TENANT)).toBe(false)
    expect(effects).toEqual([expected])
    expect(requests.some((request) => request.url.endsWith("/api/v1/license/status"))).toBe(false)
  })

  it("never puts the licence key in a request URL", async () => {
    await verifyStoredTenantLicenseOnStartup(TENANT)
    verifyReturns({ valid: false, reason: "revoked" })
    await verifyStoredTenantLicenseOnStartup(TENANT)
    expect(requests.length).toBeGreaterThan(0)
    for (const request of requests) {
      expect(request.url).not.toContain("licenseKey")
      expect(request.url).not.toContain(LICENSE_KEY)
    }
  })

  it("changes no state and logs an error when the verify response is malformed", async () => {
    verifyReturns({ valid: "yes" })
    expect(await verifyStoredTenantLicenseOnStartup(TENANT)).toBe(false)
    expect(effects).toEqual([])
    expect(logs.filter((line) => line.level === "error")).toHaveLength(1)
  })

  it("changes no state and logs an error when the status response carries tier 'free'", async () => {
    routes.set("/api/v1/license/status", () =>
      Response.json({
        data: {
          tier: "free",
          status: "active",
          features: {},
          expiresAt: null,
          gracePeriodUntil: null,
          activatedAt: null,
          lastHeartbeatAt: null,
        },
      }),
    )
    expect(await verifyStoredTenantLicenseOnStartup(TENANT)).toBe(false)
    expect(effects).toEqual([])
    expect(logs.filter((line) => line.level === "error")).toHaveLength(1)
    expect(JSON.stringify(logs)).not.toContain(LICENSE_KEY)
    expect(JSON.stringify(logs)).not.toContain(TENANT_API_KEY)
  })

  it("clears the licence and logs an error when the stored licence key opens empty", async () => {
    sealState.storedLicenseKey = ""
    expect(await verifyStoredTenantLicenseOnStartup(TENANT)).toBe(false)
    expect(effects).toEqual(["clear"])
    expect(logs.filter((line) => line.level === "error").map((line) => line.message)).toEqual([
      "startup license verification failed — could not decrypt stored license key",
    ])
    expect(logs.some((line) => line.level === "warn")).toBe(false)
  })
})

describe("syncStoredLicenceStatus", () => {
  it("stores the activation service's current licence status without re-sending the licence key", async () => {
    routes.set("/api/v1/license/status", () =>
      Response.json({
        data: {
          tier: "enterprise",
          status: "expired",
          features: {},
          expiresAt: "2026-10-01T00:00:00.000Z",
          gracePeriodUntil: null,
          activatedAt: null,
          lastHeartbeatAt: null,
        },
      }),
    )
    expect(await syncStoredLicenceStatus(TENANT, await currentRevision())).toBe(true)
    expect(effects).toEqual(["apply"])
    expect(applied[0]).toMatchObject({ tenantId: TENANT, tier: "enterprise", status: "expired" })
    expect(requests.map((request) => new URL(request.url).pathname)).toEqual(["/api/v1/license/status"])
    expect(requests[0]?.authorization).toBe(`Bearer ${TENANT_API_KEY}`)
    expect(JSON.stringify(requests)).not.toContain(LICENSE_KEY)
  })

  it("marks the stored licence suspended when the activation service has no active licence", async () => {
    routes.set("/api/v1/license/status", () =>
      Response.json(
        { error: "No active license" },
        { status: 404, headers: { "x-ellmgate-error-code": "no_active_license" } },
      ),
    )
    expect(await syncStoredLicenceStatus(TENANT, await currentRevision())).toBe(true)
    expect(effects).toEqual(["suspend"])
  })

  it("changes nothing when the stored licence changed while the status was being read", async () => {
    expect(await syncStoredLicenceStatus(TENANT, "a-revision-from-before-a-reactivation")).toBe(false)
    expect(effects).toEqual([])
  })

  it("changes nothing and never throws when the activation service fails", async () => {
    routes.set("/api/v1/license/status", () => Response.json({ error: "Unavailable" }, { status: 503 }))
    expect(await syncStoredLicenceStatus(TENANT, await currentRevision())).toBe(false)
    routes.set("/api/v1/license/status", () => {
      throw new Error("connection reset")
    })
    expect(await syncStoredLicenceStatus(TENANT, await currentRevision())).toBe(false)
    expect(effects).toEqual([])
    expect(JSON.stringify(logs)).not.toContain(TENANT_API_KEY)
  })
})
