import type { PasswordSignIn, SignInState } from "./bindings"
import { signInFailureCode, signInFailureMessage } from "./enterprise-provision"

export type PasswordStep = "credentials" | "change"

export type PasswordCommands = Readonly<{
  passwordSignIn: (email: string, password: string) => Promise<PasswordSignIn>
  changeInitialPassword: (newPassword: string) => Promise<PasswordSignIn>
}>

export type PasswordResult =
  | { readonly kind: "signed_in"; readonly state: SignInState }
  | { readonly kind: "step"; readonly step: PasswordStep; readonly error: string | null }
  | { readonly kind: "invalid_input"; readonly messageKey: InputMessageKey }

export type InputMessageKey =
  | "desktop.signIn.password.missing"
  | "desktop.signIn.change.missing"
  | "desktop.signIn.change.mismatch"

const CHANGE_STEP_REFUSALS: ReadonlySet<string> = new Set(["invalid_new_password"])

export function resultOf(reply: PasswordSignIn): PasswordResult {
  switch (reply.outcome) {
    case "signed_in":
      return { kind: "signed_in", state: reply.state }
    case "password_change_required":
      return { kind: "step", step: "change", error: null }
    case "refused":
      return {
        kind: "step",
        step: CHANGE_STEP_REFUSALS.has(reply.refusal) ? "change" : "credentials",
        error: reply.message,
      }
  }
}

function failed(step: PasswordStep, thrown: unknown): PasswordResult {
  return { kind: "step", step, error: signInFailureMessage(signInFailureCode(thrown)) }
}

export async function signInWithPassword(
  commands: PasswordCommands,
  email: string,
  password: string,
): Promise<PasswordResult> {
  const typedEmail = email.trim()
  if (!typedEmail || !password) return { kind: "invalid_input", messageKey: "desktop.signIn.password.missing" }
  try {
    return resultOf(await commands.passwordSignIn(typedEmail, password))
  } catch (thrown) {
    return failed("credentials", thrown)
  }
}

export async function changeInitialPassword(
  commands: PasswordCommands,
  newPassword: string,
  confirmPassword: string,
): Promise<PasswordResult> {
  if (!newPassword) return { kind: "invalid_input", messageKey: "desktop.signIn.change.missing" }
  if (newPassword !== confirmPassword) return { kind: "invalid_input", messageKey: "desktop.signIn.change.mismatch" }
  try {
    return resultOf(await commands.changeInitialPassword(newPassword))
  } catch (thrown) {
    return failed("change", thrown)
  }
}
