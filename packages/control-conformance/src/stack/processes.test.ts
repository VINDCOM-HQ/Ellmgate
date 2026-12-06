import { afterEach, describe, expect, it } from "bun:test"
import { childEnv } from "./processes"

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
