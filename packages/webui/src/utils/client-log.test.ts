import { describe, expect, it } from "bun:test"
import {
  clientLogEmits,
  clientLogThreshold,
  createClientLog,
  errorNameOf,
  formatClientLogLine,
  managedClientLogLevel,
  setManagedClientLogLevel,
  type ClientLogLevel,
} from "./client-log"

function capture(dev: boolean, managed: { level: ClientLogLevel | undefined } = { level: undefined }) {
  const lines: Array<{ level: ClientLogLevel; line: string }> = []
  const log = createClientLog({
    scope: "webui",
    dev,
    managedLevel: () => managed.level,
    clock: () => new Date(0),
    sink: (level, line) => lines.push({ level, line }),
  })
  return { log, lines }
}

describe("client log", () => {
  it("writes lowercase levels with the scope, message and defined fields", () => {
    const { log, lines } = capture(false)
    log.warn("gateway request refused", { status: 403, code: "forbidden", skipped: undefined })
    expect(lines).toEqual([
      {
        level: "warn",
        line: '[webui] [1970-01-01T00:00:00.000Z] [warn] gateway request refused {"status":403,"code":"forbidden"}',
      },
    ])
  })

  it("drops debug and info lines outside development builds but still returns them", () => {
    const { log, lines } = capture(false)
    expect(log.debug("detail")).toBe("[1970-01-01T00:00:00.000Z] [debug] detail")
    log.info("state")
    log.error("broken")
    expect(lines.map((entry) => entry.level)).toEqual(["error"])
    expect(clientLogEmits("info", clientLogThreshold(true, undefined))).toBe(true)
    expect(clientLogEmits("debug", clientLogThreshold(false, undefined))).toBe(false)
  })

  it("emits every level in development builds", () => {
    const { log, lines } = capture(true)
    log.debug("a")
    log.info("b")
    expect(lines.map((entry) => entry.level)).toEqual(["debug", "info"])
  })

  it("keeps warn and error before sign-in and applies the managed level once the bootstrap delivers it", () => {
    const managed: { level: ClientLogLevel | undefined } = { level: undefined }
    const { log, lines } = capture(false, managed)
    log.info("before sign-in")
    log.warn("before sign-in")
    managed.level = "debug"
    log.debug("after bootstrap")
    managed.level = "error"
    log.warn("quietened")
    log.error("still written")
    expect(lines.map((entry) => entry.level)).toEqual(["warn", "debug", "error"])
  })

  it("lets the managed level quieten a development build too", () => {
    const { log, lines } = capture(true, { level: "warn" })
    log.debug("a")
    log.info("b")
    log.warn("c")
    expect(lines.map((entry) => entry.level)).toEqual(["warn"])
  })

  it("orders the levels from error to debug", () => {
    expect(clientLogEmits("error", "error")).toBe(true)
    expect(clientLogEmits("warn", "error")).toBe(false)
    expect(clientLogEmits("info", "info")).toBe(true)
    expect(clientLogEmits("debug", "info")).toBe(false)
  })

  it("holds the managed level for every log that does not supply its own", () => {
    setManagedClientLogLevel("info")
    expect(managedClientLogLevel()).toBe("info")
    const lines: ClientLogLevel[] = []
    const log = createClientLog({ scope: "x", dev: false, sink: (level) => lines.push(level) })
    log.info("shown")
    setManagedClientLogLevel(undefined)
    log.info("hidden")
    expect(lines).toEqual(["info"])
  })

  it("reverts a managed debug level to info once its end passes, without a new bootstrap", () => {
    const until = "2026-12-06T00:00:00.000Z"
    setManagedClientLogLevel("debug", until)
    expect(managedClientLogLevel(Date.parse(until) - 1)).toBe("debug")
    expect(managedClientLogLevel(Date.parse(until))).toBe("info")
    setManagedClientLogLevel("warn", until)
    expect(managedClientLogLevel(Date.parse(until) + 1)).toBe("warn")
    setManagedClientLogLevel(undefined)
    expect(managedClientLogLevel()).toBeUndefined()
  })

  it("reduces an error to its class name and never its message", () => {
    expect(errorNameOf(new TypeError("token abc for person@example.test"))).toBe("TypeError")
    expect(errorNameOf("raw string")).toBe("NonError")
    const odd = Object.assign(new Error("x"), { name: "bad name <script>" })
    expect(errorNameOf(odd)).toBe("Error")
    expect(
      formatClientLogLine(new Date(0), "error", "m", { errorName: errorNameOf(new RangeError("secret")) }),
    ).not.toContain("secret")
  })
})
