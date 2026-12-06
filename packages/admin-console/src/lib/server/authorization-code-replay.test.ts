import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test"

const state = {
  used: null as { family: string; tid: string; sub: string } | null,
  revokedFamilies: [] as string[],
  updates: [] as Array<Record<string, unknown>>,
  revocations: [] as Array<Record<string, unknown>>,
  audits: [] as Array<{ event: string; details: Record<string, unknown> }>,
}

mock.module("#lib/server/oidc-authz.ts", () => ({
  takeReplayedCode: async () => {
    const used = state.used
    state.used = null
    return used
  },
  revokeRefreshFamily: async (family: string) => {
    state.revokedFamilies.push(family)
    return 1
  },
}))
mock.module("#db", () => ({
  db: () => ({
    update: () => ({
      set: (values: Record<string, unknown>) => ({
        where: async () => {
          state.updates.push(values)
        },
      }),
    }),
  }),
}))
mock.module("#lib/server/user-credential-revocation.ts", () => ({
  revokeUserCredentials: async (input: Record<string, unknown>) => {
    state.revocations.push(input)
    return { sessionsRevoked: 0, refreshTokensRevoked: 0 }
  },
}))
mock.module("#lib/server/auth.ts", () => ({
  auditAuthEvent: async (event: string, details: Record<string, unknown>) => {
    state.audits.push({ event, details })
  },
}))

const { AuthorizationCodeReplay } = await import("./authorization-code-replay")

afterAll(() => {
  mock.restore()
})

const FAMILY = "f".repeat(43)

describe("AuthorizationCodeReplay.respond", () => {
  beforeEach(() => {
    state.used = null
    state.revokedFamilies = []
    state.updates = []
    state.revocations = []
    state.audits = []
  })

  it("does nothing for a code that was never redeemed", async () => {
    expect(await AuthorizationCodeReplay.respond("unknown")).toBe(false)
    expect(state.revokedFamilies).toEqual([])
    expect(state.updates).toEqual([])
    expect(state.audits).toEqual([])
  })

  it("revokes the family, moves the credential version, revokes the user's credentials and audits once", async () => {
    state.used = { family: FAMILY, tid: "tenant", sub: "user-uuid" }
    expect(await AuthorizationCodeReplay.respond("the-code")).toBe(true)
    expect(state.revokedFamilies).toEqual([FAMILY])
    expect(state.updates).toHaveLength(1)
    expect(Object.keys(state.updates[0] ?? {}).sort()).toEqual(["credentialVersion", "tokensValidAfter"])
    expect(state.revocations).toEqual([{ tenantId: "tenant", userUuid: "user-uuid", subjects: ["user-uuid"] }])
    expect(state.audits).toEqual([
      {
        event: "auth_failure",
        details: {
          tenantId: "tenant",
          userId: "user-uuid",
          path: "/api/oidc/token",
          reason: "local.code_replay_detected",
          subjectSpace: "console",
        },
      },
    ])
    expect(JSON.stringify(state.audits)).not.toContain("the-code")
    expect(await AuthorizationCodeReplay.respond("the-code")).toBe(false)
  })
})
