import { describe, expect, it } from "bun:test"
import { LocalAuth } from "#lib/server/local-auth.ts"
import { SetupForm } from "./setup-form"

const fields = (password: string, confirm = password): SetupForm.Fields => ({
  setupCode: "ABCD-EFGH-JKLM-NPQR",
  email: "owner@example.com",
  password,
  confirm,
})

describe("SetupForm", () => {
  it("accepts an owner password of 12 to 128 characters that matches its confirmation", () => {
    expect(SetupForm.issue(fields("a".repeat(12)))).toBeNull()
    expect(SetupForm.issue(fields("a".repeat(128)))).toBeNull()
    expect(SetupForm.canSubmit(fields("a".repeat(128)), false)).toBe(true)
  })

  it("refuses a password longer than 128 characters before it is sent", () => {
    const long = "a".repeat(129)
    expect(SetupForm.issue(fields(long))).toBe("Password must be at most 128 characters.")
    expect(SetupForm.passwordNote(long)).toBe("Use at most 128 characters.")
    expect(SetupForm.canSubmit(fields(long), false)).toBe(false)
  })

  it("refuses a password shorter than 12 characters and a mismatched confirmation", () => {
    expect(SetupForm.issue(fields("a".repeat(11)))).toBe("Password must be at least 12 characters.")
    expect(SetupForm.passwordNote("a".repeat(11))).toBe("Use at least 12 characters.")
    expect(SetupForm.passwordNote("")).toBeNull()
    expect(SetupForm.issue(fields("a".repeat(12), "b".repeat(12)))).toBe("Passwords do not match.")
    expect(SetupForm.canSubmit(fields("a".repeat(12), "b".repeat(12)), false)).toBe(false)
  })

  it("needs a setup code and an email, and is not sent twice while submitting", () => {
    expect(SetupForm.canSubmit({ ...fields("a".repeat(12)), setupCode: "  " }, false)).toBe(false)
    expect(SetupForm.canSubmit({ ...fields("a".repeat(12)), email: "" }, false)).toBe(false)
    expect(SetupForm.canSubmit(fields("a".repeat(12)), true)).toBe(false)
  })

  it("counts characters the way the server does, so the client and server agree at both limits", () => {
    const samples = [
      "a".repeat(11),
      "a".repeat(12),
      "a".repeat(128),
      "a".repeat(129),
      "\u{1F600}".repeat(128),
      "\u{1F600}".repeat(129),
      "e\u0301".repeat(128),
      "e\u0301".repeat(129),
      "\u00e9".repeat(129),
    ]
    for (const password of samples) {
      expect({ length: password.length, client: SetupForm.issue(fields(password)) }).toEqual({
        length: password.length,
        client: LocalAuth.passwordLengthError(password),
      })
    }
    expect(SetupForm.MIN_PASSWORD_LENGTH).toBe(LocalAuth.MIN_PASSWORD_LENGTH)
    expect(SetupForm.MAX_PASSWORD_LENGTH).toBe(LocalAuth.MAX_PASSWORD_LENGTH)
  })
})
