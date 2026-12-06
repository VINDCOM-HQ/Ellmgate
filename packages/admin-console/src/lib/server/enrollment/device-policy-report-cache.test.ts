import { beforeEach, describe, expect, it } from "bun:test"
import { DEVICE_POLICY_REPORT_TTL_MS, createReportCache } from "./device-policy-report-cache"

const T1 = "a0000000-0000-1000-8000-000000000001"
const T2 = "b0000000-0000-1000-8000-000000000002"

let loads: string[] = []
let cache = createReportCache<string>()
const cachedDevicePolicyReport = (...args: Parameters<typeof cache.get>) => cache.get(...args)

function loader(label: string) {
  return async () => {
    loads.push(label)
    return label
  }
}

beforeEach(() => {
  cache = createReportCache<string>()
  loads = []
})

describe("createReportCache", () => {
  it("serves the same report for a tenant and window for sixty seconds", async () => {
    expect(DEVICE_POLICY_REPORT_TTL_MS).toBe(60_000)
    expect(await cachedDevicePolicyReport(T1, "7d", 0, loader("first"))).toBe("first")
    expect(await cachedDevicePolicyReport(T1, "7d", 59_999, loader("second"))).toBe("first")
    expect(await cachedDevicePolicyReport(T1, "7d", 60_000, loader("third"))).toBe("third")
    expect(loads).toEqual(["first", "third"])
  })

  it("keeps tenants and windows apart", async () => {
    await cachedDevicePolicyReport(T1, "7d", 0, loader("t1-7d"))
    expect(await cachedDevicePolicyReport(T1, "24h", 0, loader("t1-24h"))).toBe("t1-24h")
    expect(await cachedDevicePolicyReport(T2, "7d", 0, loader("t2-7d"))).toBe("t2-7d")
    expect(loads).toEqual(["t1-7d", "t1-24h", "t2-7d"])
  })

  it("shares one load between concurrent requests and does not keep a failed load", async () => {
    const [a, b] = await Promise.all([
      cachedDevicePolicyReport(T1, "30d", 0, loader("once")),
      cachedDevicePolicyReport(T1, "30d", 0, loader("twice")),
    ])
    expect([a, b]).toEqual(["once", "once"])
    const failing = async (): Promise<string> => {
      throw new Error("database unavailable")
    }
    await expect(cachedDevicePolicyReport(T2, "30d", 0, failing)).rejects.toThrow("database unavailable")
    expect(await cachedDevicePolicyReport(T2, "30d", 1, loader("recovered"))).toBe("recovered")
  })

  it("forgets one tenant on request", async () => {
    await cachedDevicePolicyReport(T1, "7d", 0, loader("old"))
    await cachedDevicePolicyReport(T2, "7d", 0, loader("other"))
    cache.forget(T1)
    expect(await cachedDevicePolicyReport(T1, "7d", 1, loader("new"))).toBe("new")
    expect(await cachedDevicePolicyReport(T2, "7d", 1, loader("unused"))).toBe("other")
  })

  it("stays bounded however many tenants ask", async () => {
    for (let index = 0; index < 200; index += 1) {
      await cachedDevicePolicyReport(`tenant-${index}`, "7d", 0, loader(`t${index}`))
    }
    expect(await cachedDevicePolicyReport("tenant-0", "7d", 1, loader("reloaded"))).toBe("reloaded")
  })
})
