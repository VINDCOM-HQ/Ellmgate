import { describe, it, expect, mock, beforeEach, afterAll } from "bun:test"
import type { SessionData } from "./session-store"

let authMode: "local" | "oidc" = "local"
const destroyed: string[] = []

mock.module("#lib/server/auth-mode.ts", () => ({
  resolveAuthMode: () => authMode,
}))

mock.module("#lib/server/session-store.ts", () => ({
  SessionStore: {
    destroy: async (id: string) => {
      destroyed.push(id)
    },
  },
}))

const { sessionForAuthMode } = await import("./session-auth-mode")

function session(idpType: string): SessionData {
  return {
    id: `sess-${idpType}`,
    csrfToken: "c",
    tenantId: "t",
    userId: "u",
    email: "u@example.test",
    displayName: "U",
    groups: [],
    directoryId: idpType === "local" ? "local" : "dir",
    idpType,
    idpToken: null,
    idpTokenExp: 0,
    refreshToken: null,
    createdAt: Date.now(),
    lastActivityAt: Date.now(),
    idleTimeoutMs: 1_800_000,
    absoluteTimeoutMs: 28_800_000,
    createdFromIp: "127.0.0.1",
  }
}

describe("sessionForAuthMode", () => {
  beforeEach(() => {
    authMode = "local"
    destroyed.length = 0
  })

  it("ends a single sign-on session once the console is in local sign-in mode", async () => {
    expect(await sessionForAuthMode(session("entra"))).toBeNull()
    expect(destroyed).toEqual(["sess-entra"])
  })

  it("keeps a local session in local sign-in mode", async () => {
    const local = session("local")
    expect(await sessionForAuthMode(local)).toBe(local)
    expect(destroyed).toEqual([])
  })

  it("keeps single sign-on and local break-glass sessions while single sign-on is active", async () => {
    authMode = "oidc"
    const sso = session("okta")
    const local = session("local")
    expect(await sessionForAuthMode(sso)).toBe(sso)
    expect(await sessionForAuthMode(local)).toBe(local)
    expect(destroyed).toEqual([])
  })

  it("passes a missing session through", async () => {
    expect(await sessionForAuthMode(null)).toBeNull()
  })
})

afterAll(() => {
  mock.restore()
})
