import { afterAll, afterEach, describe, expect, it, mock, setSystemTime, spyOn } from "bun:test"
import { activationFixtureData } from "./activation-contract-fixtures/read-fixture"

const ACTIVATION_URL = "https://activation.example.com"
const START = new Date("2026-12-07T12:06:00.000Z")
const R1 = "revision-1"
const R2 = "revision-2"

const statusSyncs: string[] = []
const statusSyncRevisions: string[] = []

mock.module("#lib/server/license-sync.ts", () => ({
  resolveTenantActivationAccess: async () => ({ activationServerUrl: ACTIVATION_URL, tenantApiKey: "ellmgate_key" }),
  syncStoredLicenceStatus: async (tenantId: string, revision: string) => {
    statusSyncs.push(tenantId)
    statusSyncRevisions.push(revision)
    return true
  },
}))

mock.module("#lib/server/server-logger.ts", () => ({
  logger: { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined },
}))

const statuses: number[] = []
let upstreamCalls = 0
let gate: Promise<void> | null = null
const holds: Promise<void>[] = []

const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async () => {
  upstreamCalls += 1
  const hold = holds.shift()
  if (hold !== undefined) await hold
  if (gate !== null) await gate
  const status = statuses.shift() ?? 200
  if (status !== 200) return Response.json({ error: "Forbidden" }, { status })
  return Response.json({ data: activationFixtureData("entitlement-token.json") })
})

const { getEntitlementTokenForGateway, forgetEntitlementToken, ENTITLEMENT_DENIAL_CACHE_MS } = await import(
  "./entitlement-token-cache"
)

afterEach(() => {
  setSystemTime()
  statuses.length = 0
  statusSyncs.length = 0
  statusSyncRevisions.length = 0
  upstreamCalls = 0
  gate = null
  holds.length = 0
})

afterAll(() => {
  fetchSpy.mockRestore()
  mock.restore()
})

describe("getEntitlementTokenForGateway", () => {
  it.each([401, 403])("caches a %d for 60 seconds per tenant", async (status) => {
    const tenantId = `tenant-denied-${status}`
    setSystemTime(START)
    statuses.push(status, status)
    expect(await getEntitlementTokenForGateway(tenantId, R1)).toBeNull()
    setSystemTime(new Date(START.getTime() + ENTITLEMENT_DENIAL_CACHE_MS - 1))
    expect(await getEntitlementTokenForGateway(tenantId, R1)).toBeNull()
    expect(upstreamCalls).toBe(1)

    setSystemTime(new Date(START.getTime() + ENTITLEMENT_DENIAL_CACHE_MS + 1))
    expect(await getEntitlementTokenForGateway(tenantId, R1)).toBeNull()
    expect(upstreamCalls).toBe(2)
  })

  it("does not share a denial across tenants", async () => {
    setSystemTime(START)
    statuses.push(403)
    expect(await getEntitlementTokenForGateway("tenant-a", R1)).toBeNull()
    const token = await getEntitlementTokenForGateway("tenant-b", R1)
    expect(token?.kid).toBe("dpl_6c29bb07959841afdf5c15a129c49df0")
    expect(upstreamCalls).toBe(2)
  })

  it("drops a cached token once the activation server refuses the tenant", async () => {
    const tenantId = "tenant-revoked"
    setSystemTime(new Date("2026-12-07T11:06:00.000Z"))
    expect(await getEntitlementTokenForGateway(tenantId, R1)).not.toBeNull()
    setSystemTime(new Date("2026-12-07T13:00:00.000Z"))
    statuses.push(403)
    expect(await getEntitlementTokenForGateway(tenantId, R1)).toBeNull()
  })

  it("does not cache other failures as denials", async () => {
    const tenantId = "tenant-unavailable"
    setSystemTime(START)
    statuses.push(503)
    expect(await getEntitlementTokenForGateway(tenantId, R1)).toBeNull()
    expect(await getEntitlementTokenForGateway(tenantId, R1)).not.toBeNull()
    expect(upstreamCalls).toBe(2)
  })

  it("never serves a cached token past its expiry when a refresh fails", async () => {
    const tenantId = "tenant-expired-cache"
    setSystemTime(new Date("2026-12-07T11:06:00.000Z"))
    expect(await getEntitlementTokenForGateway(tenantId, R1)).not.toBeNull()
    setSystemTime(new Date("2026-12-07T13:00:00.000Z"))
    statuses.push(503)
    expect(await getEntitlementTokenForGateway(tenantId, R1)).not.toBeNull()
    setSystemTime(new Date("2026-12-07T13:02:00.000Z"))
    statuses.push(503)
    expect(await getEntitlementTokenForGateway(tenantId, R1)).toBeNull()
  })

  it("never serves a token that is already expired when it arrives", async () => {
    setSystemTime(new Date("2026-12-07T13:06:00.000Z"))
    expect(await getEntitlementTokenForGateway("tenant-stale-answer", R1)).toBeNull()
  })

  it("shares one refresh between concurrent callers for a tenant", async () => {
    setSystemTime(START)
    let release: () => void = () => undefined
    gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const first = getEntitlementTokenForGateway("tenant-concurrent", R1)
    const second = getEntitlementTokenForGateway("tenant-concurrent", R1)
    const other = getEntitlementTokenForGateway("tenant-concurrent-other", R1)
    release()
    const [a, b, c] = await Promise.all([first, second, other])
    expect(a).not.toBeNull()
    expect(b).toEqual(a)
    expect(c).not.toBeNull()
    expect(upstreamCalls).toBe(2)
  })
})

describe("getEntitlementTokenForGateway after a licence change", () => {
  it("never serves the previous token once the licence revision changes, even with the activation server down", async () => {
    const tenantId = "tenant-downgraded"
    setSystemTime(START)
    expect(await getEntitlementTokenForGateway(tenantId, R1)).not.toBeNull()
    statuses.push(503)
    expect(await getEntitlementTokenForGateway(tenantId, R2)).toBeNull()
    expect(upstreamCalls).toBe(2)
  })

  it("fetches the new licence's token on the first call after the change, then serves it from the cache", async () => {
    const tenantId = "tenant-upgraded"
    setSystemTime(START)
    expect(await getEntitlementTokenForGateway(tenantId, R1)).not.toBeNull()
    expect(await getEntitlementTokenForGateway(tenantId, R2)).not.toBeNull()
    expect(await getEntitlementTokenForGateway(tenantId, R2)).not.toBeNull()
    expect(upstreamCalls).toBe(2)
  })

  it("does not let a refusal recorded for the previous revision hold back the new one", async () => {
    const tenantId = "tenant-reactivated"
    setSystemTime(START)
    statuses.push(403)
    expect(await getEntitlementTokenForGateway(tenantId, R1)).toBeNull()
    expect(await getEntitlementTokenForGateway(tenantId, R2)).not.toBeNull()
    expect(upstreamCalls).toBe(2)
  })

  it("keeps only the current revision, so a revision seen earlier is fetched again", async () => {
    const tenantId = "tenant-flapping"
    setSystemTime(START)
    await getEntitlementTokenForGateway(tenantId, R1)
    await getEntitlementTokenForGateway(tenantId, R2)
    statuses.push(503)
    expect(await getEntitlementTokenForGateway(tenantId, R1)).toBeNull()
    expect(upstreamCalls).toBe(3)
  })

  it("never shares a refresh between callers on different revisions", async () => {
    setSystemTime(START)
    let release: () => void = () => undefined
    gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const before = getEntitlementTokenForGateway("tenant-mid-change", R1)
    const after = getEntitlementTokenForGateway("tenant-mid-change", R2)
    release()
    await Promise.all([before, after])
    expect(upstreamCalls).toBe(2)
  })

  it("does not let a late refresh for the previous revision evict the current token", async () => {
    const tenantId = "tenant-late-refresh"
    setSystemTime(START)
    let release: () => void = () => undefined
    holds.push(
      new Promise<void>((resolve) => {
        release = resolve
      }),
    )
    const late = getEntitlementTokenForGateway(tenantId, R1)
    await Bun.sleep(0)
    expect(await getEntitlementTokenForGateway(tenantId, R2)).not.toBeNull()
    release()
    await late
    expect(await getEntitlementTokenForGateway(tenantId, R2)).not.toBeNull()
    expect(upstreamCalls).toBe(2)
  })

  it("serves nothing once the tenant's token is forgotten", async () => {
    const tenantId = "tenant-forgotten"
    setSystemTime(START)
    expect(await getEntitlementTokenForGateway(tenantId, R1)).not.toBeNull()
    forgetEntitlementToken(tenantId)
    statuses.push(503)
    expect(await getEntitlementTokenForGateway(tenantId, R1)).toBeNull()
  })
})

describe("a refused token updates the stored licence", () => {
  it("re-reads the licence status from the activation service once when the token is refused with 403", async () => {
    const tenantId = "tenant-ended"
    setSystemTime(START)
    statuses.push(403)
    expect(await getEntitlementTokenForGateway(tenantId, R1)).toBeNull()
    expect(await getEntitlementTokenForGateway(tenantId, R1)).toBeNull()
    expect(statusSyncs).toEqual([tenantId])
  })

  it("re-reads the status once per licence revision, so a refusal that persists does not repeat it", async () => {
    const tenantId = "tenant-still-refused"
    setSystemTime(START)
    statuses.push(403, 403, 403)
    await getEntitlementTokenForGateway(tenantId, R1)
    setSystemTime(new Date(START.getTime() + ENTITLEMENT_DENIAL_CACHE_MS + 1))
    await getEntitlementTokenForGateway(tenantId, R1)
    await getEntitlementTokenForGateway(tenantId, R2)
    expect(upstreamCalls).toBe(3)
    expect(statusSyncRevisions).toEqual([R1, R2])
  })

  it("leaves a 401, an outage and a served token to the heartbeat", async () => {
    setSystemTime(START)
    statuses.push(401, 503)
    await getEntitlementTokenForGateway("tenant-unauthorised", R1)
    await getEntitlementTokenForGateway("tenant-outage", R1)
    await getEntitlementTokenForGateway("tenant-served", R1)
    expect(statusSyncs).toEqual([])
  })
})
