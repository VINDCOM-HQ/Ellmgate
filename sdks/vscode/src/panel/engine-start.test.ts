import { describe, expect, it } from "bun:test"
import { EngineStart } from "./engine-start"

const ESCAPE = String.fromCharCode(27)

describe("EngineStart", () => {
  it("waits long enough for a cold debug engine but keeps the release window", () => {
    expect(EngineStart.waitMs("development")).toBeGreaterThanOrEqual(90_000)
    expect(EngineStart.waitMs("release")).toBe(20_000)
    expect(EngineStart.attempts("release", 300)).toBe(67)
  })

  it("tells a developer how to build a missing engine, and a release user only what failed", () => {
    const development = EngineStart.launchFailed("development", "ellmgate-engine", "spawn ellmgate-engine ENOENT")
    expect(development).toStartWith('Failed to launch "ellmgate-engine": spawn ellmgate-engine ENOENT\n')
    expect(development).toContain("bun run bundle-engine")
    expect(EngineStart.launchFailed("release", "/usr/bin/ellmgate-engine", "EACCES")).toBe(
      'Failed to launch "/usr/bin/ellmgate-engine": EACCES',
    )
  })

  it("names how far the engine got", () => {
    expect(EngineStart.stage("", false)).toBe("silent")
    expect(EngineStart.stage("opening storage\n", false)).toBe("started")
    expect(EngineStart.stage("", true)).toBe("listening")
  })

  it("shows the engine's own last lines without colour codes", () => {
    const output =
      `${ESCAPE}[33m WARN${ESCAPE}[0m refused\n\n` +
      Array.from({ length: 30 }, (_, index) => `line ${index}`).join("\n")
    const lines = EngineStart.lastLines(output)
    expect(lines).toHaveLength(12)
    expect(lines.at(-1)).toBe("line 29")
    expect(EngineStart.lastLines(`${ESCAPE}[33m WARN${ESCAPE}[0m refused`)).toEqual([" WARN refused"])
  })

  it("reports an engine that stops with its exit code and output", () => {
    const text = EngineStart.exited(1, "Error: could not open protected local storage\n")
    expect(text).toContain("stopped while starting (exit code 1)")
    expect(text).toContain("  Error: could not open protected local storage")
  })

  it("explains a timeout by stage and never gives release builds development advice", () => {
    expect(EngineStart.timedOut("development", "silent", "")).toContain("The engine printed nothing.")
    expect(EngineStart.timedOut("development", "started", "x")).toContain("serve:agent")
    for (const stage of ["silent", "started", "listening"] as const) {
      const text = EngineStart.timedOut("release", stage, "x")
      expect(text).toContain("within 20 s")
      expect(text).not.toContain("bun ")
      expect(text).not.toContain("bin/")
      expect(text).not.toContain("debug")
    }
  })
})
