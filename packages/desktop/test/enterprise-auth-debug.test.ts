import { describe, expect, it } from "bun:test"
import {
  applyManagedDebugLogLevel,
  createDebugLog,
  debugConsoleSwitch,
  debugLogRecords,
  debugLogThreshold,
  managedDebugLogLevel,
  type DebugLogLevel,
} from "../src/enterprise-auth-debug"

function harness(
  dev: boolean,
  consoleOn = false,
  managed: { level: DebugLogLevel | undefined } = { level: undefined },
) {
  const written: Array<{ level: DebugLogLevel; message: string }> = []
  const mirrored: Array<{ level: DebugLogLevel; line: string }> = []
  const log = createDebugLog({
    threshold: () => debugLogThreshold(dev, managed.level),
    write: async (level, message) => {
      written.push({ level, message })
    },
    consoleEnabled: () => consoleOn,
    consoleSink: (level, line) => mirrored.push({ level, line }),
    clock: () => new Date(0),
    flushIntervalMs: 60_000,
  })
  return { log, written, mirrored }
}

describe("desktop enterprise auth debug log", () => {
  it("writes lowercase levels to the log file", async () => {
    const { log, written } = harness(false)
    log.info("signOut: user-initiated sign out")
    log.error("signIn: failed:", "ports_busy")
    await log.flush()
    expect(written).toEqual([
      { level: "info", message: "signOut: user-initiated sign out" },
      { level: "error", message: "signIn: failed: ports_busy" },
    ])
  })

  it("drops debug lines in release builds and keeps them in development builds", async () => {
    const release = harness(false)
    release.log.debug("resumeEngineSignIn: not resumed:", "expired")
    await release.log.flush()
    expect(release.written).toEqual([])

    const dev = harness(true)
    dev.log.debug("resumeEngineSignIn: not resumed:", "expired")
    await dev.log.flush()
    expect(dev.written).toEqual([{ level: "debug", message: "resumeEngineSignIn: not resumed: expired" }])
    expect(debugLogRecords("info", debugLogThreshold(false, undefined))).toBe(true)
  })

  it("mirrors to the console only when debugging is switched on, at the matching level", async () => {
    const quiet = harness(false)
    quiet.log.error("signIn: failed:", "x")
    expect(quiet.mirrored).toEqual([])

    const loud = harness(false, true)
    loud.log.warn("reauth: slow")
    loud.log.info("signOut: user-initiated sign out")
    expect(loud.mirrored).toEqual([
      { level: "warn", line: "[enterprise-debug 1970-01-01T00:00:00.000Z] [warn] reauth: slow" },
      { level: "info", line: "[enterprise-debug 1970-01-01T00:00:00.000Z] [info] signOut: user-initiated sign out" },
    ])
    await loud.log.flush()
  })

  it("keeps flushing when one write fails", async () => {
    const written: string[] = []
    const log = createDebugLog({
      threshold: () => "info",
      write: async (_level, message) => {
        if (message === "first") throw new Error("log unavailable")
        written.push(message)
      },
      consoleEnabled: () => false,
      flushIntervalMs: 60_000,
    })
    log.info("first")
    log.info("second")
    await log.flush()
    expect(written).toEqual(["second"])
  })

  it("records at the managed level once the engine delivers one, in release and development builds", async () => {
    const managed: { level: DebugLogLevel | undefined } = { level: undefined }
    const release = harness(false, false, managed)
    release.log.debug("before")
    managed.level = "debug"
    release.log.debug("after")
    managed.level = "error"
    release.log.warn("quietened")
    release.log.error("kept")
    await release.log.flush()
    expect(release.written.map((entry) => entry.message)).toEqual(["after", "kept"])

    const dev = harness(true, false, { level: "warn" })
    dev.log.debug("dropped")
    dev.log.info("dropped")
    await dev.log.flush()
    expect(dev.written).toEqual([])
  })

  it("never mirrors to the console in a release build, whatever the local switch says", () => {
    expect(debugConsoleSwitch(false, () => true)).toBe(false)
    expect(debugConsoleSwitch(true, () => true)).toBe(true)
    expect(debugConsoleSwitch(true, () => false)).toBe(false)
  })

  it("holds the managed level for the shared debug log", () => {
    applyManagedDebugLogLevel("warn")
    expect(managedDebugLogLevel()).toBe("warn")
    applyManagedDebugLogLevel(undefined)
    expect(managedDebugLogLevel()).toBeUndefined()
  })

  it("reverts a managed debug level to info once its end passes", () => {
    const until = "2026-12-06T00:00:00.000Z"
    applyManagedDebugLogLevel("debug", until)
    expect(managedDebugLogLevel(Date.parse(until) - 1)).toBe("debug")
    expect(managedDebugLogLevel(Date.parse(until))).toBe("info")
    applyManagedDebugLogLevel(undefined)
  })

  it("caps the pending queue, drops the oldest lines and reports the drops once", async () => {
    const written: Array<{ level: DebugLogLevel; message: string }> = []
    const log = createDebugLog({
      threshold: () => "debug",
      write: async (level, message) => {
        written.push({ level, message })
      },
      consoleEnabled: () => false,
      flushIntervalMs: 60_000,
      maxPending: 3,
    })
    for (const index of [1, 2, 3, 4, 5]) log.info(`line ${index}`)
    expect(log.dropped()).toBe(2)
    await log.flush()
    expect(written).toEqual([
      { level: "warn", message: "debug log dropped 2 lines while the log writer was behind" },
      { level: "info", message: "line 3" },
      { level: "info", message: "line 4" },
      { level: "info", message: "line 5" },
    ])
    log.info("line 6")
    await log.flush()
    expect(written.at(-1)).toEqual({ level: "info", message: "line 6" })
    expect(written).toHaveLength(5)
    expect(log.dropped()).toBe(2)
  })
})
