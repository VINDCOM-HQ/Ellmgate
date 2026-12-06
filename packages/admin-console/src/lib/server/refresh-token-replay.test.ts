import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test"

type Replay = { kind: "within_grace" | "replayed"; used: { family: string; tid: string; sub: string } }

const state = {
  replay: null as Replay | null,
  revokedFamilies: [] as string[],
  audits: [] as Array<{ event: string; details: Record<string, unknown> }>,
}

mock.module("#lib/server/oidc-authz.ts", () => ({
  takeReplayedRefresh: async () => state.replay,
  revokeRefreshFamily: async (family: string) => {
    state.revokedFamilies.push(family)
    return 1
  },
}))
mock.module("#lib/server/auth.ts", () => ({
  auditAuthEvent: async (event: string, details: Record<string, unknown>) => {
    state.audits.push({ event, details })
  },
}))

const { RefreshTokenReplay } = await import("./refresh-token-replay")

afterAll(() => {
  mock.restore()
})

const FAMILY = "f".repeat(43)
const USED = { family: FAMILY, tid: "tenant", sub: "user-uuid" }

describe("RefreshTokenReplay.respond", () => {
  beforeEach(() => {
    state.replay = null
    state.revokedFamilies = []
    state.audits = []
  })

  it("does nothing for a refresh token that was never rotated", async () => {
    expect(await RefreshTokenReplay.respond("unknown")).toBe(false)
    expect(state.revokedFamilies).toEqual([])
    expect(state.audits).toEqual([])
  })

  it("leaves the family alone for a reuse inside the grace window, such as a retried refresh", async () => {
    state.replay = { kind: "within_grace", used: USED }
    expect(await RefreshTokenReplay.respond("raced")).toBe(false)
    expect(state.revokedFamilies).toEqual([])
    expect(state.audits).toEqual([])
  })

  it("revokes the whole family and audits a reuse after the grace window, without the token", async () => {
    state.replay = { kind: "replayed", used: USED }
    expect(await RefreshTokenReplay.respond("the-refresh-token")).toBe(true)
    expect(state.revokedFamilies).toEqual([FAMILY])
    expect(state.audits).toEqual([
      {
        event: "auth_failure",
        details: {
          tenantId: "tenant",
          userId: "user-uuid",
          path: "/api/oidc/token",
          reason: "local.refresh_replay_detected",
          subjectSpace: "console",
        },
      },
    ])
    expect(JSON.stringify(state.audits)).not.toContain("the-refresh-token")
  })
})
