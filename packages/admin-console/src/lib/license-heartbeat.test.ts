import { afterAll, afterEach, describe, expect, it, mock, spyOn } from "bun:test"
import { HEARTBEAT_HMAC_HEADER, verifyHeartbeatPayload } from "@vindcom/platform-core/security/heartbeat-integrity"
import { activationFixtureResponse } from "#lib/server/activation-contract-fixtures/read-fixture.ts"

const TENANT = "11111111-2222-4333-8444-555555555555"
const ACTIVATION_URL = "https://activation.example.com"
const OLD_KEY = "ellmgate_old_tenant_key"
const NEW_KEY = "ellmgate_new_tenant_key"

type LogLine = { level: string; message: string; fields: Record<string, unknown> }
type Sent = { body: string; signature: string; bearer: string }

const logs: LogLine[] = []

function log(level: string) {
  return (message: string, fields: Record<string, unknown> = {}) => {
    logs.push({ level, message, fields })
  }
}

mock.module("#db", () => ({ db: () => ({}) }))
mock.module("#lib/server/tenant-credential-seal.ts", () => ({ openTenantCredential: async () => "" }))
mock.module("#lib/server/license-seats.ts", () => ({ countActiveSeats: async () => 0 }))
mock.module("#lib/server/activation-provision.ts", () => ({
  refreshTenantActivationApiKey: async () => ({ apiKey: "" }),
}))
mock.module("#lib/server/license-activation-state.ts", () => ({
  applyActivationServerHeartbeatState: async () => undefined,
  markStoredLicenseSuspended: async () => undefined,
}))
mock.module("#lib/server/server-logger.ts", () => ({
  logger: { debug: log("debug"), info: log("info"), warn: log("warn"), error: log("error") },
}))

const { deliverTenantHeartbeat } = await import("./license-heartbeat")
const { postActivationHeartbeat } = await import("#lib/server/activation-heartbeat-client.ts")

const tenant = { id: TENANT, name: "Acme", tenantApiKey: OLD_KEY, licenseKey: "IRB-KEY", currentSeatCount: 4 }

function harness(responses: Array<() => Response>) {
  const sent: Sent[] = []
  const applied: Array<Record<string, unknown>> = []
  const suspended: string[] = []
  const sleeps: number[] = []
  const reRegistrations: string[] = []
  let clock = Date.parse("2026-06-01T00:00:00.000Z")
  const queue = [...responses]
  const spy = spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
    const headers = new Headers(init?.headers)
    sent.push({
      body: typeof init?.body === "string" ? init.body : "",
      signature: headers.get(HEARTBEAT_HMAC_HEADER) ?? "",
      bearer: headers.get("authorization") ?? "",
    })
    const next = queue.shift()
    if (!next) throw new TypeError("fetch failed")
    return next()
  })
  const deps = {
    post: postActivationHeartbeat,
    refreshApiKey: async (target: { id: string }) => {
      reRegistrations.push(target.id)
      return NEW_KEY
    },
    applyState: async (tenantId: string, data: Record<string, unknown>) => {
      applied.push({ tenantId, ...data })
    },
    markSuspended: async (tenantId: string) => {
      suspended.push(tenantId)
    },
    sleep: async (ms: number) => {
      sleeps.push(ms)
    },
    now: () => {
      clock += 1000
      return new Date(clock)
    },
    random: () => 0.5,
  }
  return { sent, applied, suspended, sleeps, reRegistrations, deps, restore: () => spy.mockRestore() }
}

function sentAt(entry: Sent | undefined): string {
  return JSON.parse(entry?.body ?? "{}").sentAt
}

const serverError = () => Response.json({ error: "Internal error" }, { status: 503 })

let active: ReturnType<typeof harness> | null = null

function setup(responses: Array<() => Response>) {
  active = harness(responses)
  return active
}

afterEach(() => {
  active?.restore()
  active = null
  logs.length = 0
})

afterAll(() => {
  mock.restore()
})

describe("deliverTenantHeartbeat", () => {
  it("applies heartbeat.json on success with the licence key, seat count and version in a signed payload", async () => {
    const run = setup([() => activationFixtureResponse("heartbeat.json")])
    expect(await deliverTenantHeartbeat(tenant, ACTIVATION_URL, run.deps)).toBe("applied")
    const body = JSON.parse(run.sent[0]?.body ?? "{}")
    expect(body).toMatchObject({ tenantId: TENANT, licenseKey: "IRB-KEY", currentSeatCount: 4 })
    expect(typeof body.adminConsoleVersion).toBe("string")
    expect(await verifyHeartbeatPayload(run.sent[0]?.body ?? "", run.sent[0]?.signature ?? "", OLD_KEY, TENANT)).toBe(
      true,
    )
    expect(run.applied[0]).toMatchObject({ tenantId: TENANT, status: "active" })
  })

  it("leaves a 5xx to the next scheduled heartbeat instead of retrying the POST", async () => {
    const run = setup([serverError, () => activationFixtureResponse("heartbeat.json")])
    expect(await deliverTenantHeartbeat(tenant, ACTIVATION_URL, run.deps)).toBe("deferred")
    expect(run.sent).toHaveLength(1)
    expect(run.sleeps).toEqual([])
    expect(run.applied).toEqual([])
  })

  it("builds the one 429 retry with a new sentAt and a new signature", async () => {
    const tooMany = () =>
      Response.json({ error: "Too many requests" }, { status: 429, headers: { "Retry-After": "1" } })
    const run = setup([tooMany, () => activationFixtureResponse("heartbeat.json")])
    expect(await deliverTenantHeartbeat(tenant, ACTIVATION_URL, run.deps)).toBe("applied")
    expect(run.sent).toHaveLength(2)
    expect(new Set(run.sent.map(sentAt)).size).toBe(2)
    expect(new Set(run.sent.map((entry) => entry.signature)).size).toBe(2)
    for (const entry of run.sent) {
      expect(await verifyHeartbeatPayload(entry.body, entry.signature, OLD_KEY, TENANT)).toBe(true)
    }
  })

  it("makes only one 429 retry and treats a second 429 as a failure", async () => {
    const tooMany = () =>
      Response.json({ error: "Too many requests" }, { status: 429, headers: { "Retry-After": "2" } })
    const run = setup([tooMany, tooMany, () => activationFixtureResponse("heartbeat.json")])
    expect(await deliverTenantHeartbeat(tenant, ACTIVATION_URL, run.deps)).toBe("deferred")
    expect(run.sent).toHaveLength(2)
    expect(run.sleeps).toEqual([2000])
  })

  it("caps a 429 Retry-After at one hour", async () => {
    const huge = () =>
      Response.json({ error: "Too many requests" }, { status: 429, headers: { "Retry-After": "86400" } })
    const run = setup([huge, () => activationFixtureResponse("heartbeat.json")])
    expect(await deliverTenantHeartbeat(tenant, ACTIVATION_URL, run.deps)).toBe("applied")
    expect(run.sleeps).toEqual([3_600_000])
  })

  it("spreads the wait with jitter when a 429 carries no Retry-After", async () => {
    const bare = () => Response.json({ error: "Too many requests" }, { status: 429 })
    const run = setup([bare, () => activationFixtureResponse("heartbeat.json")])
    expect(await deliverTenantHeartbeat(tenant, ACTIVATION_URL, { ...run.deps, random: () => 1 })).toBe("applied")
    expect(run.sleeps).toEqual([1200])
  })

  it("does not retry a 409 replay rejection", async () => {
    const run = setup([() => Response.json({ error: "Replayed heartbeat" }, { status: 409 })])
    expect(await deliverTenantHeartbeat(tenant, ACTIVATION_URL, run.deps)).toBe("rejected")
    expect(run.sent).toHaveLength(1)
    expect(run.sleeps).toEqual([])
    expect(run.applied).toEqual([])
  })

  it("logs the house activation code of a refusal, never the server's error text", async () => {
    const run = setup([() => Response.json({ error: "Replayed heartbeat at /srv/heartbeat" }, { status: 409 })])
    expect(await deliverTenantHeartbeat(tenant, ACTIVATION_URL, run.deps)).toBe("rejected")
    expect(JSON.stringify(logs)).not.toContain("/srv/heartbeat")
    expect(JSON.stringify(logs)).toContain("activation_conflict")
  })

  it("re-registers once on 401 and retries once with the refreshed key", async () => {
    const run = setup([
      () => Response.json({ error: "Unauthorized" }, { status: 401 }),
      () => activationFixtureResponse("heartbeat.json"),
    ])
    expect(await deliverTenantHeartbeat(tenant, ACTIVATION_URL, run.deps)).toBe("applied")
    expect(run.reRegistrations).toEqual([TENANT])
    expect(run.sent.map((entry) => entry.bearer)).toEqual([`Bearer ${OLD_KEY}`, `Bearer ${NEW_KEY}`])
    expect(await verifyHeartbeatPayload(run.sent[1]?.body ?? "", run.sent[1]?.signature ?? "", NEW_KEY, TENANT)).toBe(
      true,
    )
  })

  it("re-registers only once when the refreshed key is also refused", async () => {
    const unauthorized = () => Response.json({ error: "Unauthorized" }, { status: 401 })
    const run = setup([unauthorized, unauthorized, unauthorized])
    expect(await deliverTenantHeartbeat(tenant, ACTIVATION_URL, run.deps)).toBe("rejected")
    expect(run.reRegistrations).toHaveLength(1)
    expect(run.sent).toHaveLength(2)
  })

  it("re-registers on a 403 HMAC verification failure", async () => {
    const run = setup([
      () => Response.json({ error: "HMAC signature verification failed" }, { status: 403 }),
      () => activationFixtureResponse("heartbeat.json"),
    ])
    expect(await deliverTenantHeartbeat(tenant, ACTIVATION_URL, run.deps)).toBe("applied")
    expect(run.reRegistrations).toEqual([TENANT])
  })

  it("waits for Retry-After on 429 before retrying", async () => {
    const run = setup([
      () => Response.json({ error: "Too many requests" }, { status: 429, headers: { "Retry-After": "7" } }),
      () => activationFixtureResponse("heartbeat.json"),
    ])
    expect(await deliverTenantHeartbeat(tenant, ACTIVATION_URL, run.deps)).toBe("applied")
    expect(run.sleeps).toEqual([7000])
  })

  it("marks the licence suspended on 403 'No active license' without data", async () => {
    const run = setup([() => Response.json({ error: "No active license" }, { status: 403 })])
    expect(await deliverTenantHeartbeat(tenant, ACTIVATION_URL, run.deps)).toBe("suspended")
    expect(run.suspended).toEqual([TENANT])
    expect(run.sent).toHaveLength(1)
  })

  it("leaves a 403 from a firewall in front of the activation server to the next scheduled heartbeat", async () => {
    const run = setup([() => new Response("<html>Forbidden</html>", { status: 403 })])
    expect(await deliverTenantHeartbeat(tenant, ACTIVATION_URL, run.deps)).toBe("deferred")
    expect(run.sent).toHaveLength(1)
    expect(run.applied).toEqual([])
    expect(run.suspended).toEqual([])
    expect(run.reRegistrations).toEqual([])
  })

  it("applies data.status from an authoritative 403 body", async () => {
    const body = {
      error: "No active license",
      data: { status: "suspended", expiresAt: null, warnings: [], gracePeriodUntil: null },
    }
    const run = setup([() => Response.json(body, { status: 403 })])
    expect(await deliverTenantHeartbeat(tenant, ACTIVATION_URL, run.deps)).toBe("applied")
    expect(run.applied[0]).toMatchObject({ tenantId: TENANT, status: "suspended" })
    expect(run.applied[0]?.features).toBeUndefined()
  })

  it("does not retry other client errors and leaves state unchanged on a malformed success body", async () => {
    const run = setup([() => Response.json({ data: { status: "free" } })])
    expect(await deliverTenantHeartbeat(tenant, ACTIVATION_URL, run.deps)).toBe("malformed")
    expect(run.applied).toEqual([])
    expect(logs.some((line) => line.level === "error")).toBe(true)
  })

  it("leaves a network error to the next scheduled heartbeat without secrets in the log", async () => {
    const run = setup([])
    expect(await deliverTenantHeartbeat(tenant, ACTIVATION_URL, run.deps)).toBe("deferred")
    expect(run.sent).toHaveLength(1)
    expect(JSON.stringify(logs)).not.toContain(OLD_KEY)
    expect(JSON.stringify(logs)).not.toContain("IRB-KEY")
  })
})
