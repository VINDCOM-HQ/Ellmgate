import { describe, expect, test } from "bun:test"
import { initialsFor, readHandedOffUser, toSignedInUser } from "./signed-in-user"

describe("signed-in user", () => {
  test("accepts a user with either an email or a display name", () => {
    expect(toSignedInUser({ email: "a@b.c" })).toEqual({ email: "a@b.c", displayName: "" })
    expect(toSignedInUser({ displayName: "Ada" })).toEqual({ email: "", displayName: "Ada" })
    expect(toSignedInUser({})).toBeNull()
    expect(toSignedInUser(undefined)).toBeNull()
  })

  test("reads a user handed off by the auth gate", () => {
    const user = { email: "x@y.z", displayName: "X" }
    expect(readHandedOffUser({ __ellmgateEnterpriseUser: user })).toBe(user)
    expect(readHandedOffUser({})).toBeNull()
  })

  test("derives initials from two words or the first two letters", () => {
    expect(initialsFor({ email: "", displayName: "ada lovelace" })).toBe("AL")
    expect(initialsFor({ email: "grace.hopper@example.test", displayName: "" })).toBe("GH")
    expect(initialsFor({ email: "", displayName: "Linus" })).toBe("LI")
    expect(initialsFor({ email: "", displayName: "  " })).toBe("")
    expect(initialsFor(null)).toBe("")
  })
})
