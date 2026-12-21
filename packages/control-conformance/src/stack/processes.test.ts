import { afterEach, describe, expect, it, spyOn, test } from "bun:test"
import { childEnv, waitForHttp } from "./processes"

const NAMES = ["CARGO_INCREMENTAL", "CARGO_BUILD_JOBS", "CONFORMANCE_UNRELATED_SECRET"] as const
const saved = Object.fromEntries(NAMES.map((name) => [name, process.env[name]]))

afterEach(() => {
  for (const name of NAMES) {
    const value = saved[name]
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
})

describe("childEnv", () => {
  it("passes the run's cargo build settings to the builds it starts, so they reuse the prepared target", () => {
    process.env.CARGO_INCREMENTAL = "0"
    process.env.CARGO_BUILD_JOBS = "2"
    const env = childEnv({ CARGO_TARGET_DIR: "/target" })
    expect(env.CARGO_INCREMENTAL).toBe("0")
    expect(env.CARGO_BUILD_JOBS).toBe("2")
    expect(env.CARGO_TARGET_DIR).toBe("/target")
  })

  it("leaves out variables outside the allowlist", () => {
    process.env.CONFORMANCE_UNRELATED_SECRET = "not-for-children"
    expect(childEnv({})).not.toHaveProperty("CONFORMANCE_UNRELATED_SECRET")
  })
})

test("a wall-clock jump during startup still allows a final bounded health probe", async () => {
  const now = Date.now.bind(Date)
  const wallClock = spyOn(Date, "now")
  let probes = 0
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      probes++
      if (probes === 1) wallClock.mockImplementation(() => now() + 600_000)
      return new Response(null, { status: probes > 1 ? 200 : 503 })
    },
  })
  try {
    expect(await waitForHttp(server.url.href, 75, (status) => status === 200)).toBe(true)
    expect(probes).toBe(2)
  } finally {
    wallClock.mockRestore()
    server.stop(true)
  }
})
