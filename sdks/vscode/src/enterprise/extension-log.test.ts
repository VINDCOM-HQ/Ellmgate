import { afterEach, describe, expect, it } from "bun:test"
import {
  applyManagedLogLevel,
  bindExtensionLog,
  channelThreshold,
  effectiveThreshold,
  extensionLog,
  type ExtensionLog,
} from "./extension-log"

type Line = { level: string; message: string; args: unknown[] }

function recordingLog(lines: Line[], logLevel?: number): ExtensionLog & { logLevel?: number } {
  const record =
    (level: string) =>
    (message: string, ...args: unknown[]) => {
      lines.push({ level, message, args })
    }
  return { debug: record("debug"), info: record("info"), warn: record("warn"), error: record("error"), logLevel }
}

const bindings: Array<{ dispose(): void }> = []

afterEach(() => {
  bindings.splice(0).forEach((binding) => binding.dispose())
  applyManagedLogLevel(undefined)
})

describe("extension log", () => {
  it("writes nothing and never throws before the output channel is bound", () => {
    expect(() => extensionLog().warn("early line")).not.toThrow()
  })

  it("sends lines to the bound output channel at their level", () => {
    const lines: Line[] = []
    bindings.push(bindExtensionLog(recordingLog(lines)))
    extensionLog().warn("sign-in did not complete", { errorName: "TypeError" })
    extensionLog().info("signed in")
    expect(lines).toEqual([
      { level: "warn", message: "sign-in did not complete", args: [{ errorName: "TypeError" }] },
      { level: "info", message: "signed in", args: [] },
    ])
  })

  it("goes silent again once its binding is disposed, without unbinding a newer channel", () => {
    const first: Line[] = []
    const second: Line[] = []
    const firstBinding = bindExtensionLog(recordingLog(first))
    bindings.push(bindExtensionLog(recordingLog(second)))
    firstBinding.dispose()
    extensionLog().error("still bound")
    expect(first).toEqual([])
    expect(second).toHaveLength(1)
  })

  it("drops lines below the managed level", () => {
    const lines: Line[] = []
    bindings.push(bindExtensionLog(recordingLog(lines)))
    applyManagedLogLevel("warn")
    extensionLog().debug("detail")
    extensionLog().info("signed in")
    extensionLog().warn("slow refresh")
    extensionLog().error("failed")
    expect(lines.map((line) => line.level)).toEqual(["warn", "error"])
  })

  it("drops debug lines once the managed debug end has passed", () => {
    const lines: Line[] = []
    bindings.push(bindExtensionLog(recordingLog(lines)))
    applyManagedLogLevel("debug", "2000-01-01T00:00:00.000Z")
    extensionLog().debug("hidden after the end")
    extensionLog().info("shown")
    applyManagedLogLevel("debug", "2099-01-01T00:00:00.000Z")
    extensionLog().debug("shown before the end")
    expect(lines.map((line) => line.message)).toEqual(["shown", "shown before the end"])
  })

  it("uses the stricter of the managed level and the channel's own level", () => {
    const lines: Line[] = []
    bindings.push(bindExtensionLog(recordingLog(lines, 4)))
    applyManagedLogLevel("debug")
    extensionLog().info("hidden by the channel level")
    extensionLog().warn("shown")
    expect(lines.map((line) => line.level)).toEqual(["warn"])
    expect(effectiveThreshold("error", 2)).toBe("error")
    expect(effectiveThreshold("debug", 3)).toBe("info")
    expect(effectiveThreshold(undefined, 3)).toBe("info")
  })

  it("writes nothing while the channel is off", () => {
    const lines: Line[] = []
    bindings.push(bindExtensionLog(recordingLog(lines, 0)))
    extensionLog().error("off")
    expect(lines).toEqual([])
    expect(channelThreshold(0)).toBeNull()
    expect(channelThreshold(1)).toBe("debug")
    expect(channelThreshold(5)).toBe("error")
  })
})
