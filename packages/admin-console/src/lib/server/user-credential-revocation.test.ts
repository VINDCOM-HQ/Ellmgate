import { beforeEach, describe, expect, mock, test } from "bun:test"

const TENANT = "11110000-0000-4000-8000-000000000001"
const USER = "55550000-0000-4000-8000-000000000005"
const SUBJECT = "local:member@corp.example"

const state = { sessionsFail: false, refreshFail: false }
const sessionCalls: string[] = []
const refreshCalls: string[] = []
const loggedErrors: string[] = []

mock.module("#lib/server/session-store.ts", () => ({
  SessionStore: {
    revokeAllForUser: async (tenantId: string, subject: string) => {
      if (state.sessionsFail) throw new Error("redis unavailable")
      sessionCalls.push(`${tenantId}:${subject}`)
      return subject === USER ? 2 : 1
    },
  },
}))

mock.module("#lib/server/oidc-authz.ts", () => ({
  revokeRefreshTokensForUser: async (tenantId: string, subject: string) => {
    if (state.refreshFail) throw new Error("redis unavailable")
    refreshCalls.push(`${tenantId}:${subject}`)
    return subject === USER ? 4 : 0
  },
}))

mock.module("#lib/server/server-logger.ts", () => ({
  logger: {
    info: () => {},
    warn: () => {},
    debug: () => {},
    error: (message: string) => {
      loggedErrors.push(message)
    },
  },
}))

const { revokeUserCredentials } = await import("./user-credential-revocation")

describe("revokeUserCredentials", () => {
  beforeEach(() => {
    state.sessionsFail = false
    state.refreshFail = false
    sessionCalls.length = 0
    refreshCalls.length = 0
    loggedErrors.length = 0
  })

  test("revokes console sessions and local refresh tokens under every subject, deduplicated", async () => {
    const result = await revokeUserCredentials({
      tenantId: TENANT,
      userUuid: USER,
      subjects: [USER, SUBJECT, USER, ""],
    })
    expect(result).toEqual({ sessionsRevoked: 3, refreshTokensRevoked: 4 })
    expect(sessionCalls).toEqual([`${TENANT}:${USER}`, `${TENANT}:${SUBJECT}`])
    expect(refreshCalls).toEqual([`${TENANT}:${USER}`, `${TENANT}:${SUBJECT}`])
  })

  test("always includes the console user id even when the caller omits it", async () => {
    await revokeUserCredentials({ tenantId: TENANT, userUuid: USER, subjects: [SUBJECT] })
    expect(refreshCalls).toEqual([`${TENANT}:${USER}`, `${TENANT}:${SUBJECT}`])
  })

  test("reports a session revocation failure as null without hiding the refresh result", async () => {
    state.sessionsFail = true
    const result = await revokeUserCredentials({ tenantId: TENANT, userUuid: USER, subjects: [SUBJECT] })
    expect(result).toEqual({ sessionsRevoked: null, refreshTokensRevoked: 4 })
    expect(loggedErrors).toHaveLength(1)
  })

  test("reports a refresh revocation failure as null without hiding the session result", async () => {
    state.refreshFail = true
    const result = await revokeUserCredentials({ tenantId: TENANT, userUuid: USER, subjects: [SUBJECT] })
    expect(result).toEqual({ sessionsRevoked: 3, refreshTokensRevoked: null })
    expect(loggedErrors).toHaveLength(1)
  })
})
