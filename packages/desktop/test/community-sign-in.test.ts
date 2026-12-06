import { describe, expect, it } from "bun:test"
import type { PasswordSignIn, SignInState } from "../src/bindings"
import { changeInitialPassword, resultOf, signInWithPassword, type PasswordCommands } from "../src/community-sign-in"
import { signInFailureMessage } from "../src/enterprise-provision"
import { messages } from "../src/l10n/messages/en"

const STATE: SignInState = {
  signedIn: true,
  expiresAt: null,
  subject: "user",
  email: "member@corp.example",
  displayName: null,
}

type Call = { readonly command: string; readonly args: readonly string[] }

function fakeCommands(reply: PasswordSignIn | Error, calls: Call[]): PasswordCommands {
  const answer = async (command: string, args: readonly string[]) => {
    calls.push({ command, args })
    if (reply instanceof Error) throw "unreachable"
    return reply
  }
  return {
    passwordSignIn: (email, password) => answer("passwordSignIn", [email, password]),
    changeInitialPassword: (newPassword) => answer("changeInitialPassword", [newPassword]),
  }
}

describe("resultOf", () => {
  it("signs in, asks for a new password or stays on the step the refusal belongs to", () => {
    expect(resultOf({ outcome: "signed_in", state: STATE })).toEqual({ kind: "signed_in", state: STATE })
    expect(resultOf({ outcome: "password_change_required" })).toEqual({ kind: "step", step: "change", error: null })
    expect(resultOf({ outcome: "refused", refusal: "invalid_new_password", message: "Too short." })).toEqual({
      kind: "step",
      step: "change",
      error: "Too short.",
    })
    expect(resultOf({ outcome: "refused", refusal: "session_expired", message: "The sign-in took too long." })).toEqual(
      { kind: "step", step: "credentials", error: "The sign-in took too long." },
    )
    expect(resultOf({ outcome: "refused", refusal: "invalid_credentials", message: "Invalid credentials." })).toEqual({
      kind: "step",
      step: "credentials",
      error: "Invalid credentials.",
    })
  })
})

describe("signInWithPassword", () => {
  it("sends the trimmed email and the password once to the native command", async () => {
    const calls: Call[] = []
    const result = await signInWithPassword(
      fakeCommands({ outcome: "signed_in", state: STATE }, calls),
      "  member@corp.example ",
      "pw",
    )
    expect(result).toEqual({ kind: "signed_in", state: STATE })
    expect(calls).toEqual([{ command: "passwordSignIn", args: ["member@corp.example", "pw"] }])
  })

  it("sends nothing without both fields", async () => {
    const calls: Call[] = []
    const commands = fakeCommands({ outcome: "password_change_required" }, calls)
    expect(await signInWithPassword(commands, " ", "pw")).toEqual({
      kind: "invalid_input",
      messageKey: "desktop.signIn.password.missing",
    })
    expect(await signInWithPassword(commands, "a@b.example", "")).toMatchObject({ kind: "invalid_input" })
    expect(calls).toEqual([])
  })

  it("shows a fixed message for a native failure code", async () => {
    const result = await signInWithPassword(fakeCommands(new Error("x"), []), "a@b.example", "pw")
    expect(result).toEqual({ kind: "step", step: "credentials", error: signInFailureMessage("unreachable") })
  })
})

describe("changeInitialPassword", () => {
  it("checks the confirmation before anything is sent", async () => {
    const calls: Call[] = []
    const commands = fakeCommands({ outcome: "signed_in", state: STATE }, calls)
    expect(await changeInitialPassword(commands, "", "")).toEqual({
      kind: "invalid_input",
      messageKey: "desktop.signIn.change.missing",
    })
    expect(await changeInitialPassword(commands, "a long new password", "a different one")).toEqual({
      kind: "invalid_input",
      messageKey: "desktop.signIn.change.mismatch",
    })
    expect(calls).toEqual([])
  })

  it("sends only the new password; the session never leaves the native side", async () => {
    const calls: Call[] = []
    const result = await changeInitialPassword(
      fakeCommands({ outcome: "signed_in", state: STATE }, calls),
      "a long new password",
      "a long new password",
    )
    expect(result).toEqual({ kind: "signed_in", state: STATE })
    expect(calls).toEqual([{ command: "changeInitialPassword", args: ["a long new password"] }])
  })

  it("keeps the change step on a native failure", async () => {
    const result = await changeInitialPassword(fakeCommands(new Error("x"), []), "pw-new-1", "pw-new-1")
    expect(result).toMatchObject({ kind: "step", step: "change" })
  })
})

describe("sign-in strings", () => {
  it("has an English message for every key the forms use", () => {
    const keys = [
      "desktop.signIn.password.missing",
      "desktop.signIn.change.missing",
      "desktop.signIn.change.mismatch",
      "desktop.signIn.password.title",
      "desktop.signIn.change.title",
    ]
    expect(keys.filter((key) => !(key in messages))).toEqual([])
    expect(signInFailureMessage("password_required")).toBe("Sign in with your email and password.")
  })
})
