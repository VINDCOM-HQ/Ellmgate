import { describe, expect, it } from "bun:test"
import type { SignInState } from "../src/bindings"
import { identityInitials, identityLabel, identityOf } from "../src/auth-identity"

const state = (email: string | null, displayName: string | null): SignInState => ({
  signedIn: true,
  expiresAt: null,
  subject: "user",
  email,
  displayName,
})

describe("identityOf", () => {
  it("keeps the email and display name of the signed-in person", () => {
    expect(identityOf(state("ada@corp.example", "Ada Lovelace"))).toEqual({
      email: "ada@corp.example",
      displayName: "Ada Lovelace",
    })
  })

  it("trims both, and treats a blank display name as missing", () => {
    expect(identityOf(state("  ada@corp.example ", "   "))).toEqual({ email: "ada@corp.example", displayName: null })
  })

  it("has no identity without an email, so sign-in asks for one", () => {
    expect(identityOf(state(null, "Ada"))).toBeNull()
    expect(identityOf(state("  ", "Ada"))).toBeNull()
  })
})

describe("identityLabel", () => {
  it("prefers the display name and falls back to the email", () => {
    expect(identityLabel({ email: "ada@corp.example", displayName: "Ada" })).toBe("Ada")
    expect(identityLabel({ email: "ada@corp.example", displayName: null })).toBe("ada@corp.example")
  })
})

describe("identityInitials", () => {
  it("takes the first and last initials of a display name", () => {
    expect(identityInitials({ email: "x@y.z", displayName: "Ada King Lovelace" })).toBe("AL")
  })

  it("takes one initial from a single name", () => {
    expect(identityInitials({ email: "x@y.z", displayName: "morgan" })).toBe("M")
  })

  it("reads the email's local part when there is no display name", () => {
    expect(identityInitials({ email: "ada.lovelace@corp.example", displayName: null })).toBe("AL")
  })

  it("keeps a character that is more than one code unit whole", () => {
    expect(identityInitials({ email: "x@y.z", displayName: "𝒜da" })).toBe("𝒜")
  })

  it("never returns an empty avatar", () => {
    expect(identityInitials({ email: "@corp.example", displayName: null })).toBe("?")
  })
})
