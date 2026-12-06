import { describe, expect, it } from "bun:test"
import type { EngineProvision } from "@vindcom/platform-core/enrollment/engine-provision"
import { EFFECTIVE_SETTINGS_PATH, readManagedLogLevel, refreshManagedLogLevel } from "../src/managed-log-level"
import { desktopClientHeader, engineAuthorization } from "../src/enterprise-provision"

const ENGINE = {
  baseUrl: "http://127.0.0.1:4096",
  clientHeader: desktopClientHeader("2026.12.0"),
  headers: engineAuthorization("engine-password"),
}

type Seen = { url: string; method: string; headers: Readonly<Record<string, string>> }

function fakeEngine(status: number, body: unknown, seen: Seen[] = []): EngineProvision.Fetcher {
  return async (url, init) => {
    seen.push({ url, method: init.method, headers: init.headers })
    return { status, text: async () => JSON.stringify(body) }
  }
}

describe("desktop managed log level", () => {
  it("reads the Desktop level from the engine's effective settings", async () => {
    const seen: Seen[] = []
    const body = { data: { logging: { level: "warn", components: { desktop: "debug" } } } }
    expect(await readManagedLogLevel(fakeEngine(200, body, seen), ENGINE)).toEqual({ kind: "read", level: "debug" })
    expect(seen[0]?.url).toBe(`${ENGINE.baseUrl}${EFFECTIVE_SETTINGS_PATH}`)
    expect(seen[0]?.method).toBe("GET")
    expect(seen[0]?.headers.Authorization).toStartWith("Basic ")
  })

  it("uses the default level without a Desktop override and none without a logging block", async () => {
    const withDefault = { data: { logging: { level: "error", components: { tui: "debug" } } } }
    expect(await readManagedLogLevel(fakeEngine(200, withDefault), ENGINE)).toEqual({ kind: "read", level: "error" })
    expect(await readManagedLogLevel(fakeEngine(200, { data: { defaultModel: null } }), ENGINE)).toEqual({
      kind: "read",
      level: undefined,
    })
  })

  it("keeps the last level when the engine refuses or cannot be reached", async () => {
    const applied: Array<string | undefined> = []
    const apply = (level: string | undefined) => {
      applied.push(level)
    }
    await refreshManagedLogLevel(fakeEngine(200, { data: { logging: { level: "info" } } }), ENGINE, apply)
    expect(await refreshManagedLogLevel(fakeEngine(503, {}), ENGINE, apply)).toEqual({ kind: "unavailable" })
    const unreachable: EngineProvision.Fetcher = async () => {
      throw new Error("connection refused")
    }
    expect(await refreshManagedLogLevel(unreachable, ENGINE, apply)).toEqual({ kind: "unavailable" })
    expect(applied).toEqual(["info"])
  })

  it("treats a body without the data envelope as unavailable", async () => {
    expect(await readManagedLogLevel(fakeEngine(200, { logging: { level: "debug" } }), ENGINE)).toEqual({
      kind: "unavailable",
    })
  })

  it("passes on the delivered debug end with the raw Desktop level", async () => {
    const until = "2099-01-01T00:00:00.000Z"
    const body = { data: { logging: { level: "warn", components: { desktop: "debug" }, debugUntil: until } } }
    const applied: Array<[string | undefined, string | undefined]> = []
    const read = await refreshManagedLogLevel(fakeEngine(200, body), ENGINE, (level, debugUntil) => {
      applied.push([level, debugUntil])
    })
    expect(read).toEqual({ kind: "read", level: "debug", debugUntil: until })
    expect(applied).toEqual([["debug", until]])
  })
})
