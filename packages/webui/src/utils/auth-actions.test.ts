import { describe, expect, it } from "bun:test"
import { logoutWith, type LogoutDeps } from "./auth-actions"

type Log = string[]

function deps(log: Log, overrides: Partial<LogoutDeps> = {}): LogoutDeps {
  return {
    refreshToken: () => "refresh-token-value",
    revoke: async (token) => {
      log.push(`revoke:${token}`)
      return true
    },
    clear: () => log.push("clear"),
    navigate: (url) => log.push(`navigate:${url}`),
    budgetMs: 50,
    ...overrides,
  }
}

describe("logoutWith", () => {
  it("revokes the refresh token at the console before clearing memory and leaving", async () => {
    const log: Log = []
    await logoutWith(deps(log))
    expect(log).toEqual(["revoke:refresh-token-value", "clear", "navigate:/login?reason=logout"])
  })

  it("still signs out when revocation fails", async () => {
    const log: Log = []
    await logoutWith(
      deps(log, {
        revoke: async () => {
          throw new Error("console unreachable")
        },
      }),
    )
    expect(log).toEqual(["clear", "navigate:/login?reason=logout"])
  })

  it("still signs out when revocation throws synchronously", async () => {
    const log: Log = []
    await logoutWith(
      deps(log, {
        revoke: () => {
          throw new Error("boom")
        },
      }),
    )
    expect(log).toEqual(["clear", "navigate:/login?reason=logout"])
  })

  it("never waits on a hanging revocation beyond its budget", async () => {
    const log: Log = []
    const started = Date.now()
    await logoutWith(deps(log, { revoke: () => new Promise(() => undefined), budgetMs: 20 }))
    expect(Date.now() - started).toBeLessThan(1_000)
    expect(log).toEqual(["clear", "navigate:/login?reason=logout"])
  })

  it("skips revocation when no refresh token is held", async () => {
    const log: Log = []
    await logoutWith(deps(log, { refreshToken: () => null }))
    expect(log).toEqual(["clear", "navigate:/login?reason=logout"])
  })
})
