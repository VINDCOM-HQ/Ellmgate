import { describe, expect, it } from "bun:test"
import { TemporaryPassword } from "./temporary-password"

describe("TemporaryPassword.generate", () => {
  it("is 20 characters from an alphabet without look-alike characters", () => {
    for (let i = 0; i < 200; i++) {
      const password = TemporaryPassword.generate()
      expect(password).toHaveLength(TemporaryPassword.LENGTH)
      expect(password).toMatch(/^[A-HJ-NP-Za-km-z2-9]+$/)
    }
  })

  it("does not repeat across many draws", () => {
    const seen = new Set(Array.from({ length: 500 }, () => TemporaryPassword.generate()))
    expect(seen.size).toBe(500)
  })
})

describe("TemporaryPassword.expiresAt", () => {
  it("expires 72 hours after it is issued", () => {
    const issued = new Date("2026-11-07T00:00:00.000Z")
    expect(TemporaryPassword.expiresAt(issued).toISOString()).toBe("2026-11-10T00:00:00.000Z")
  })
})

describe("TemporaryPassword.isExpired", () => {
  const now = new Date("2026-11-07T12:00:00.000Z")

  it("is never expired once the user has chosen their own password", () => {
    expect(TemporaryPassword.isExpired({ mustChangePassword: false, expiresAt: new Date(0) }, now)).toBe(false)
  })

  it("is expired when a temporary password is past its expiry", () => {
    const expiresAt = new Date("2026-11-07T11:59:59.000Z")
    expect(TemporaryPassword.isExpired({ mustChangePassword: true, expiresAt }, now)).toBe(true)
  })

  it("is valid before its expiry", () => {
    const expiresAt = new Date("2026-11-07T12:00:01.000Z")
    expect(TemporaryPassword.isExpired({ mustChangePassword: true, expiresAt }, now)).toBe(false)
  })

  it("treats a temporary password issued before expiry was recorded as still valid", () => {
    expect(TemporaryPassword.isExpired({ mustChangePassword: true, expiresAt: null }, now)).toBe(false)
  })
})

describe("TemporaryPassword.resetRefusal", () => {
  const base = {
    authMode: "local" as const,
    hasInteractiveSession: true,
    actorUserUuid: "actor",
    actorIsOwner: false,
    target: {
      id: "target",
      authSource: "local",
      isOwner: false,
      isServiceAccount: false,
      isAdmin: false,
      enabled: true,
    },
  }

  it("allows an admin to reset a local member", () => {
    expect(TemporaryPassword.resetRefusal(base)).toBeNull()
  })

  it("refuses when single sign-on is configured", () => {
    expect(TemporaryPassword.resetRefusal({ ...base, authMode: "oidc" })).toMatchObject({ status: 403 })
  })

  it("refuses an agent or API token caller without an interactive console session", () => {
    expect(TemporaryPassword.resetRefusal({ ...base, hasInteractiveSession: false })).toMatchObject({
      status: 403,
      code: "session_required",
    })
  })

  it("refuses an admin resetting their own password", () => {
    expect(TemporaryPassword.resetRefusal({ ...base, actorUserUuid: "target" })).toMatchObject({ status: 400 })
  })

  it("refuses resetting the owner account", () => {
    const target = { ...base.target, isOwner: true }
    expect(TemporaryPassword.resetRefusal({ ...base, target })).toMatchObject({ status: 403 })
  })

  it("refuses an account that does not sign in with a local password", () => {
    const target = { ...base.target, authSource: "oidc" }
    expect(TemporaryPassword.resetRefusal({ ...base, target })).toMatchObject({ status: 400 })
  })

  it("refuses an administrator resetting another administrator", () => {
    const target = { ...base.target, isAdmin: true }
    expect(TemporaryPassword.resetRefusal({ ...base, target })).toEqual({
      status: 403,
      code: "owner_required",
      message: "Only the owner can reset another administrator's password.",
    })
  })

  it("lets the owner reset another administrator", () => {
    const target = { ...base.target, isAdmin: true }
    expect(TemporaryPassword.resetRefusal({ ...base, actorIsOwner: true, target })).toBeNull()
  })

  it("refuses an integration service account", () => {
    const target = { ...base.target, isServiceAccount: true }
    expect(TemporaryPassword.resetRefusal({ ...base, target })).toMatchObject({ status: 400 })
  })

  it("refuses a disabled account with a clear code, even for the owner", () => {
    const target = { ...base.target, enabled: false }
    const expected = {
      status: 409,
      code: "user_disabled",
      message: "This account is disabled. Enable it before resetting its password.",
    }
    expect(TemporaryPassword.resetRefusal({ ...base, target })).toEqual(expected)
    expect(TemporaryPassword.resetRefusal({ ...base, actorIsOwner: true, target: { ...target, isAdmin: true } })).toEqual(
      expected,
    )
  })
})
