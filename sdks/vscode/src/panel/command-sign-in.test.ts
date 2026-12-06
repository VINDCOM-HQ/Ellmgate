import { describe, expect, it } from "bun:test"
import type { CommunitySignIn } from "../enterprise/community-sign-in"
import type { TokenSet } from "../enterprise/types"
import { CommandSignIn } from "./command-sign-in"
import type { PasswordSignIn } from "./password-sign-in"
import type { SignInNotice, SignInStep } from "./protocol"

const TOKENS: TokenSet = { accessToken: "access-value", refreshToken: "refresh-value", expiresAt: 1 }
const EMAIL = "dev@example.test"
const TYPED = ["typed", "value", "one"].join("-")
const CHOSEN = ["chosen", "value", "two"].join("-")

type Script = {
  readonly answers: (string | undefined)[]
  readonly outcomes: PasswordSignIn.Outcome[]
}

type Recorded = {
  readonly asked: CommunitySignIn.InputRequest[]
  readonly sent: string[][]
}

function scripted(script: Script): CommandSignIn.Deps & Recorded {
  const answers = [...script.answers]
  const outcomes = [...script.outcomes]
  const asked: CommunitySignIn.InputRequest[] = []
  const sent: string[][] = []
  const nextOutcome = (): PasswordSignIn.Outcome => {
    const outcome = outcomes.shift()
    if (!outcome) throw new Error("no outcome scripted")
    return outcome
  }
  return {
    asked,
    sent,
    ask: async (request) => {
      asked.push(request)
      return answers.shift()
    },
    password: async (email, typed) => {
      sent.push(["password", email, typed])
      return nextOutcome()
    },
    newPassword: async (chosen) => {
      sent.push(["newPassword", chosen])
      return nextOutcome()
    },
  }
}

function step(kind: SignInStep, notice: SignInNotice): PasswordSignIn.Outcome {
  return { kind: "step", message: { type: "sign_in.step", step: kind, notice } }
}

const SIGNED_IN: PasswordSignIn.Outcome = { kind: "signed_in", tokens: TOKENS }

describe("CommandSignIn.password", () => {
  it("asks for the email and a hidden password, then sends them once", async () => {
    const deps = scripted({ answers: [` ${EMAIL} `, TYPED], outcomes: [SIGNED_IN] })
    const result = await CommandSignIn.password(deps)
    expect(result).toEqual({ kind: "signed_in", tokens: TOKENS })
    expect(deps.sent).toEqual([["password", EMAIL, TYPED]])
    expect(deps.asked.map((request) => [request.title, request.password])).toEqual([
      [CommandSignIn.TITLE, false],
      [CommandSignIn.TITLE, true],
    ])
  })

  it("validates input with the same schemas as the chat", async () => {
    const deps = scripted({ answers: [], outcomes: [] })
    expect(await CommandSignIn.password(deps)).toEqual({ kind: "cancelled" })
    const emailCheck = deps.asked[0]?.validate
    expect(emailCheck?.("not an email")).toBe(CommandSignIn.EMAIL_PROBLEM)
    expect(emailCheck?.(EMAIL)).toBeNull()
  })

  it("rejects a password with a null byte before anything is sent", async () => {
    const deps = scripted({ answers: [EMAIL, "bad\u0000value"], outcomes: [] })
    const result = await CommandSignIn.password(deps)
    expect(result).toEqual({ kind: "cancelled" })
    expect(deps.sent).toEqual([])
    expect(deps.asked[1]?.validate?.("bad\u0000value")).toBe(CommandSignIn.PASSWORD_PROBLEM)
  })

  it("stops without sending when the person cancels", async () => {
    const deps = scripted({ answers: [undefined], outcomes: [] })
    expect(await CommandSignIn.password(deps)).toEqual({ kind: "cancelled" })
    expect(deps.sent).toEqual([])
  })

  it("asks again after invalid credentials, keeping the email and showing why", async () => {
    const deps = scripted({
      answers: [EMAIL, TYPED, EMAIL, TYPED],
      outcomes: [step("credentials", { code: "invalid_credentials" }), SIGNED_IN],
    })
    const result = await CommandSignIn.password(deps)
    expect(result.kind).toBe("signed_in")
    expect(deps.asked[2]?.prompt).toBe("Invalid credentials.")
    expect(deps.asked[2]?.value).toBe(EMAIL)
  })

  it("walks a forced password change and confirms the new password", async () => {
    const deps = scripted({
      answers: [EMAIL, TYPED, CHOSEN, CHOSEN],
      outcomes: [step("password_change", { code: "password_change_required" }), SIGNED_IN],
    })
    const result = await CommandSignIn.password(deps)
    expect(result.kind).toBe("signed_in")
    expect(deps.sent).toEqual([
      ["password", EMAIL, TYPED],
      ["newPassword", CHOSEN],
    ])
    expect(deps.asked[2]?.title).toBe(CommandSignIn.CHANGE_TITLE)
    expect(deps.asked[2]?.prompt).toBe("Choose a new password to finish signing in.")
    expect(deps.asked[3]?.validate?.("something else")).toBe(CommandSignIn.MISMATCH)
  })

  it("does not send a new password that was not confirmed", async () => {
    const deps = scripted({
      answers: [EMAIL, TYPED, CHOSEN, "different"],
      outcomes: [step("password_change", { code: "password_change_required" })],
    })
    expect(await CommandSignIn.password(deps)).toEqual({ kind: "cancelled" })
    expect(deps.sent).toEqual([["password", EMAIL, TYPED]])
  })

  it("ends with the reason when the server refuses outright", async () => {
    const deps = scripted({
      answers: [EMAIL, TYPED],
      outcomes: [step("credentials", { code: "rate_limited", retryAfterSeconds: 30 })],
    })
    expect(await CommandSignIn.password(deps)).toEqual({
      kind: "refused",
      text: "Too many attempts. Try again in 30 seconds.",
    })
  })

  it("gives up after five tries", async () => {
    const refused = step("credentials", { code: "invalid_credentials" })
    const deps = scripted({
      answers: Array.from({ length: 10 }, (_, index) => (index % 2 === 0 ? EMAIL : TYPED)),
      outcomes: Array.from({ length: 5 }, () => refused),
    })
    expect(await CommandSignIn.password(deps)).toEqual({ kind: "refused", text: CommandSignIn.TOO_MANY })
    expect(deps.sent).toHaveLength(CommandSignIn.MAX_ATTEMPTS)
  })
})
