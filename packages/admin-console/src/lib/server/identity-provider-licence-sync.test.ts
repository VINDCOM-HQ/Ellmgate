import { describe, it, expect, mock, beforeEach, afterEach, afterAll } from "bun:test"

const calls: string[] = []
let refreshError: Error | null = null
let savedActive = false
let licensed = false
const logged: Array<{ level: string; message: string }> = []

mock.module("#lib/server/identity-provider-store.ts", () => ({
  IdentityProviderStore: {
    refresh: async () => {
      calls.push("refresh")
      if (refreshError) throw refreshError
      return null
    },
    isSavedActive: () => savedActive,
    isLicensed: () => licensed,
  },
}))

mock.module("#lib/server/config-publisher.ts", () => ({
  IDENTITY_PROVIDER_CHANGED_CHANNEL: "identity-provider:changed",
  ConfigPublisher: {
    publishIdentityProviderChanged: async () => {
      calls.push("publish")
    },
  },
}))

mock.module("#lib/server/server-logger.ts", () => ({
  logger: {
    error: (message: string) => logged.push({ level: "error", message }),
    warn: (message: string) => logged.push({ level: "warn", message }),
    info: () => undefined,
    debug: () => undefined,
  },
}))

const {
  syncIdentityProviderWithLicence,
  startIdentityProviderLicenceRefresh,
  stopIdentityProviderLicenceRefresh,
  loadIdentityProviderAtStartup,
  IDENTITY_PROVIDER_LICENCE_REFRESH_MS,
} = await import("./identity-provider-licence-sync")

function reset(): void {
  calls.length = 0
  logged.length = 0
  refreshError = null
  savedActive = false
  licensed = false
}

async function wait(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms))
}

describe("syncIdentityProviderWithLicence", () => {
  beforeEach(reset)

  it("re-evaluates this instance and tells every other instance to re-evaluate", async () => {
    await syncIdentityProviderWithLicence()
    expect(calls).toEqual(["refresh", "publish"])
  })

  it("still notifies other instances and never throws when the local refresh fails", async () => {
    refreshError = new Error("database unavailable")
    await expect(syncIdentityProviderWithLicence()).resolves.toBeUndefined()
    expect(calls).toEqual(["refresh", "publish"])
    expect(logged.filter((entry) => entry.level === "error")).toHaveLength(1)
  })
})

describe("startIdentityProviderLicenceRefresh", () => {
  beforeEach(reset)
  afterEach(() => {
    stopIdentityProviderLicenceRefresh()
  })

  it("re-checks every 30 seconds by default so a lapse needs no restart", () => {
    expect(IDENTITY_PROVIDER_LICENCE_REFRESH_MS).toBe(30_000)
  })

  it("refreshes on the interval and stops when asked", async () => {
    startIdentityProviderLicenceRefresh(5)
    await wait(30)
    expect(calls.length).toBeGreaterThan(0)
    stopIdentityProviderLicenceRefresh()
    const seen = calls.length
    await wait(30)
    expect(calls.length).toBe(seen)
  })

  it("starts only once", async () => {
    startIdentityProviderLicenceRefresh(20)
    startIdentityProviderLicenceRefresh(20)
    await wait(30)
    expect(calls.length).toBe(1)
  })

  it("replaces a timer left behind by an earlier copy of this module after a dev server reload", async () => {
    let staleTicks = 0
    const stale = setInterval(() => {
      staleTicks += 1
    }, 5)
    const slot = (globalThis as Record<symbol, { intervalId: ReturnType<typeof setInterval> | null } | undefined>)[
      Symbol.for("ellmgate.identityProviderLicenceRefresh")
    ]
    expect(slot).toBeDefined()
    if (slot) slot.intervalId = stale
    startIdentityProviderLicenceRefresh(1_000)
    const seen = staleTicks
    await wait(30)
    clearInterval(stale)
    expect(staleTicks).toBe(seen)
  })

  it("logs and survives a failed periodic refresh without the startup warning", async () => {
    refreshError = new Error("database unavailable")
    startIdentityProviderLicenceRefresh(5)
    await wait(20)
    expect(logged.some((entry) => entry.level === "error")).toBe(true)
    expect(logged.some((entry) => entry.level === "warn")).toBe(false)
  })
})

describe("loadIdentityProviderAtStartup", () => {
  beforeEach(reset)

  it("warns once when an enabled identity provider is saved but the licence does not include it", async () => {
    savedActive = true
    licensed = false
    await loadIdentityProviderAtStartup()
    expect(calls).toEqual(["refresh"])
    expect(logged.filter((entry) => entry.level === "warn")).toHaveLength(1)
  })

  it("stays quiet when the identity provider is licensed or none is saved", async () => {
    savedActive = true
    licensed = true
    await loadIdentityProviderAtStartup()
    savedActive = false
    licensed = false
    await loadIdentityProviderAtStartup()
    expect(logged).toEqual([])
  })
})

afterAll(() => {
  mock.restore()
})
