import type { z } from "zod"
import type { CommunitySignIn } from "../enterprise/community-sign-in"
import type { TokenSet } from "../enterprise/types"
import { signInNoticeText } from "../webview/panel-failure-text"
import type { PasswordSignIn } from "./password-sign-in"
import { SignInEmail, SignInSecret, type SignInNotice } from "./protocol"

export namespace CommandSignIn {
  export const MAX_ATTEMPTS = 5
  export const TITLE = "Sign in to Ellmgate"
  export const CHANGE_TITLE = "Choose a new password"
  export const EMAIL_PROBLEM = "Enter the email address you sign in with."
  export const PASSWORD_PROBLEM = "Enter your password."
  export const MISMATCH = "The two passwords do not match."
  export const TOO_MANY = "Sign-in did not complete. Try again."

  export type Deps = {
    readonly ask: (request: CommunitySignIn.InputRequest) => Promise<string | undefined>
    readonly password: (email: string, password: string) => Promise<PasswordSignIn.Outcome>
    readonly newPassword: (password: string) => Promise<PasswordSignIn.Outcome>
  }

  export type Result =
    | { readonly kind: "signed_in"; readonly tokens: TokenSet }
    | { readonly kind: "cancelled" }
    | { readonly kind: "refused"; readonly text: string }

  type Step =
    | { readonly kind: "credentials"; readonly email: string; readonly notice?: string }
    | { readonly kind: "password_change"; readonly notice: string }

  type Next = { readonly kind: "step"; readonly step: Step } | Result

  const RETRYABLE: ReadonlySet<SignInNotice["code"]> = new Set<SignInNotice["code"]>([
    "invalid_credentials",
    "session_expired",
    "password_change_required",
    "invalid_new_password",
  ])

  function problem(schema: z.ZodType<string>, text: string): (value: string) => string | null {
    return (value) => (schema.safeParse(value).success ? null : text)
  }

  async function askValid(
    deps: Deps,
    request: CommunitySignIn.InputRequest,
    schema: z.ZodType<string>,
  ): Promise<string | undefined> {
    const value = await deps.ask(request)
    if (value === undefined) return undefined
    const parsed = schema.safeParse(value)
    return parsed.success ? parsed.data : undefined
  }

  async function credentials(deps: Deps, step: Extract<Step, { kind: "credentials" }>) {
    const email = await askValid(
      deps,
      {
        title: TITLE,
        prompt: step.notice ?? "Email address",
        password: false,
        value: step.email,
        validate: problem(SignInEmail, EMAIL_PROBLEM),
      },
      SignInEmail,
    )
    if (email === undefined) return undefined
    const typed = await askValid(
      deps,
      { title: TITLE, prompt: "Password", password: true, validate: problem(SignInSecret, PASSWORD_PROBLEM) },
      SignInSecret,
    )
    if (typed === undefined) return undefined
    return { email, outcome: await deps.password(email, typed) }
  }

  async function passwordChange(deps: Deps, step: Extract<Step, { kind: "password_change" }>) {
    const chosen = await askValid(
      deps,
      { title: CHANGE_TITLE, prompt: step.notice, password: true, validate: problem(SignInSecret, PASSWORD_PROBLEM) },
      SignInSecret,
    )
    if (chosen === undefined) return undefined
    const again = await deps.ask({
      title: CHANGE_TITLE,
      prompt: "Type the new password again",
      password: true,
      validate: (value) => (value === chosen ? null : MISMATCH),
    })
    if (again !== chosen) return undefined
    return deps.newPassword(chosen)
  }

  function after(outcome: PasswordSignIn.Outcome, email: string): Next {
    if (outcome.kind === "signed_in") return { kind: "signed_in", tokens: outcome.tokens }
    const { step, notice } = outcome.message
    const text = signInNoticeText(notice)
    if (!RETRYABLE.has(notice.code)) return { kind: "refused", text }
    if (step === "password_change") return { kind: "step", step: { kind: "password_change", notice: text } }
    return { kind: "step", step: { kind: "credentials", email, notice: text } }
  }

  async function attempt(deps: Deps, step: Step, email: string): Promise<Next> {
    if (step.kind === "credentials") {
      const sent = await credentials(deps, step)
      return sent ? after(sent.outcome, sent.email) : { kind: "cancelled" }
    }
    const outcome = await passwordChange(deps, step)
    return outcome ? after(outcome, email) : { kind: "cancelled" }
  }

  export async function password(deps: Deps): Promise<Result> {
    const run = async (step: Step, email: string, remaining: number): Promise<Result> => {
      if (remaining === 0) return { kind: "refused", text: TOO_MANY }
      const next = await attempt(deps, step, email)
      if (next.kind !== "step") return next
      const nextEmail = next.step.kind === "credentials" ? next.step.email : email
      return run(next.step, nextEmail, remaining - 1)
    }
    return run({ kind: "credentials", email: "" }, "", MAX_ATTEMPTS)
  }
}
