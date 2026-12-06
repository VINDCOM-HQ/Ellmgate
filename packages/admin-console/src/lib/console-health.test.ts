import { describe, expect, it } from "bun:test"
import { INITIAL_CONSOLE_HEALTH, nextConsoleHealth, type ConsoleHealthState } from "#lib/console-health.ts"

const PATH = "/api/v1/models"

function run(events: Parameters<typeof nextConsoleHealth>[1][]): ConsoleHealthState {
  return events.reduce(nextConsoleHealth, INITIAL_CONSOLE_HEALTH)
}

describe("nextConsoleHealth", () => {
  it("starts healthy", () => {
    expect(INITIAL_CONSOLE_HEALTH).toEqual({ status: "ok", failures: 0 })
  })

  it("follows the server health header", () => {
    expect(run([{ kind: "response", path: PATH, status: 200, health: "degraded" }]).status).toBe("degraded")
    expect(run([{ kind: "response", path: PATH, status: 500, health: "error" }]).status).toBe("error")
  })

  it("marks the console unreachable only after two network failures in a row", () => {
    const failure = { kind: "network_error", path: PATH } as const
    expect(run([failure]).status).toBe("ok")
    expect(run([failure, failure]).status).toBe("error")
  })

  it("resets the failure count on a success or a not-modified answer", () => {
    const failure = { kind: "network_error", path: PATH } as const
    for (const status of [200, 304]) {
      const state = run([failure, { kind: "response", path: PATH, status, health: null }, failure])
      expect(state).toEqual({ status: "ok", failures: 1 })
    }
  })

  it("keeps counting across error answers without a health header", () => {
    const failure = { kind: "network_error", path: PATH } as const
    const state = run([failure, { kind: "response", path: PATH, status: 500, health: null }, failure])
    expect(state).toEqual({ status: "error", failures: 2 })
  })

  it("ignores unauthorized events", () => {
    expect(run([{ kind: "unauthorized", path: PATH }])).toEqual(INITIAL_CONSOLE_HEALTH)
  })
})
