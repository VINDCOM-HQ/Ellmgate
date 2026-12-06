import { afterEach, describe, expect, it } from "bun:test"
import { applyManagedLogLevel, managedLogLevel } from "./extension-log"
import {
  EFFECTIVE_SETTINGS_PATH,
  readManagedLogLevel,
  refreshManagedLogLevel,
  type SettingsRequest,
} from "./managed-log-level"

const TARGET = { baseUrl: "http://127.0.0.1:4096/", authHeader: "Basic dGVzdA==" }

function fakeEngine(status: number, body: unknown, seen: Array<{ url: string; headers: Record<string, string> }> = []) {
  const request: SettingsRequest = async (url, headers) => {
    seen.push({ url, headers })
    return { status, json: async () => body }
  }
  return request
}

afterEach(() => {
  applyManagedLogLevel(undefined)
})

describe("managed log level", () => {
  it("reads the VS Code level from the engine's effective settings", async () => {
    const seen: Array<{ url: string; headers: Record<string, string> }> = []
    const body = { data: { defaultModel: null, logging: { level: "warn", components: { vscode: "debug" } } } }
    expect(await readManagedLogLevel(TARGET, fakeEngine(200, body, seen))).toEqual({ kind: "read", level: "debug" })
    expect(seen[0]?.url).toBe(`http://127.0.0.1:4096/api/v1${EFFECTIVE_SETTINGS_PATH}`)
    expect(seen[0]?.headers.Authorization).toBe(TARGET.authHeader)
  })

  it("falls back to the default level when VS Code has no override", async () => {
    const body = { data: { logging: { level: "error", components: { engine: "debug" } } } }
    expect(await readManagedLogLevel(TARGET, fakeEngine(200, body))).toEqual({ kind: "read", level: "error" })
  })

  it("reads no level from an engine that sends no logging block", async () => {
    expect(await readManagedLogLevel(TARGET, fakeEngine(200, { data: { defaultModel: null } }))).toEqual({
      kind: "read",
      level: undefined,
    })
  })

  it("reports the settings unavailable on a refusal or a failed request", async () => {
    expect(await readManagedLogLevel(TARGET, fakeEngine(503, {}))).toEqual({ kind: "unavailable" })
    const failing: SettingsRequest = async () => {
      throw new Error("connection refused")
    }
    expect(await readManagedLogLevel(TARGET, failing)).toEqual({ kind: "unavailable" })
  })

  it("applies a read level, clears it when the console removes it and keeps it when the engine is unreachable", async () => {
    await refreshManagedLogLevel(TARGET, fakeEngine(200, { data: { logging: { level: "info" } } }))
    expect(managedLogLevel()).toBe("info")
    await refreshManagedLogLevel(TARGET, fakeEngine(503, {}))
    expect(managedLogLevel()).toBe("info")
    await refreshManagedLogLevel(TARGET, fakeEngine(200, { data: {} }))
    expect(managedLogLevel()).toBeUndefined()
  })

  it("keeps a delivered debug end and reverts debug to info once it passes", async () => {
    const until = "2099-01-01T00:00:00.000Z"
    const body = { data: { logging: { level: "info", components: { vscode: "debug" }, debugUntil: until } } }
    expect(await readManagedLogLevel(TARGET, fakeEngine(200, body))).toEqual({
      kind: "read",
      level: "debug",
      debugUntil: until,
    })
    await refreshManagedLogLevel(TARGET, fakeEngine(200, body))
    expect(managedLogLevel()).toBe("debug")
    expect(managedLogLevel(Date.parse(until))).toBe("info")
  })
})
