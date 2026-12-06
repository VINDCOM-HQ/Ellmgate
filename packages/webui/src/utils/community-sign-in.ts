import { z } from "zod"
import type { AuthMode } from "@vindcom/platform-core/auth/auth-mode"
import { AppSignIn } from "@vindcom/platform-core/auth/app-sign-in"
import { AuthorizationChallenge } from "@vindcom/platform-core/auth/authorization-challenge"
import type { TokenSet } from "@/utils/oidc"
import {
  COMMUNITY_CLIENT_ID,
  COMMUNITY_SCOPE,
  allowsLoopbackHttp,
  communityEndpoints,
  type CommunityOptions,
} from "@/utils/community-auth"
import type { ClientEvents } from "@/utils/client-events"
import { recordClientEvent } from "@/utils/client-event-reporter"
import { transportFailureOf } from "@/utils/transport-failure"

export namespace CommunitySignIn {
  const DOUBLE_SLASH = /^[/\\]{2}/
  export const MISMATCH_MESSAGE = "The two passwords do not match."
  export const MISSING_MESSAGE = "Enter your email and password."
  export const FALLBACK_MESSAGE = "Sign-in failed. Try again."

  export const Credentials = z.object({
    email: z.string().trim().min(3).max(AuthorizationChallenge.MAX_EMAIL_LENGTH),
    password: z.string().min(1).max(AuthorizationChallenge.MAX_PASSWORD_INPUT_LENGTH),
  })
  export type Credentials = z.infer<typeof Credentials>

  export type PasswordChange = {
    readonly authSession: string
    readonly newPassword: string
    readonly confirmPassword: string
  }

  export type SubmitOptions = CommunityOptions & { readonly report?: (report: ClientEvents.Report) => void }

  export type Transition =
    | { readonly kind: "signed_in"; readonly tokens: TokenSet }
    | { readonly kind: "change_password"; readonly authSession: string; readonly message: string | null }
    | { readonly kind: "credentials"; readonly message: string }

  const REFUSAL_CODES: ReadonlyMap<string, string> = new Map([
    [AppSignIn.MESSAGES.insecure, "insecure_issuer"],
    [AppSignIn.MESSAGES.unavailable, "unreachable"],
    [AppSignIn.MESSAGES.invalid, "invalid_reply"],
    [AppSignIn.MESSAGES.notAvailable, "not_available"],
  ])

  function failureCode(error: unknown): string {
    if (error instanceof AppSignIn.Refused) return REFUSAL_CODES.get(error.message) ?? "refused"
    return transportFailureOf(error) ?? "unexpected"
  }

  function reportFailure(options: SubmitOptions, errorCode: string): void {
    const report = options.report ?? recordClientEvent
    report({ code: "sign_in_failed_client", errorCode })
  }

  function failureMessage(error: unknown): string {
    return error instanceof AppSignIn.Refused ? error.message : FALLBACK_MESSAGE
  }

  function transitionOf(result: AppSignIn.Result): Transition {
    switch (result.kind) {
      case "signed_in":
        return { kind: "signed_in", tokens: { ...result.tokens } }
      case "password_change_required":
        return { kind: "change_password", authSession: result.authSession, message: null }
      case "invalid_new_password":
        return { kind: "change_password", authSession: result.authSession, message: result.message }
      default:
        return { kind: "credentials", message: AppSignIn.message(result) }
    }
  }

  async function run(signal: AuthMode.Signal, step: AuthorizationChallenge.Step, options: CommunityOptions) {
    const endpoints = await communityEndpoints(signal, options)
    const result = await AppSignIn.submit(
      {
        endpoints,
        clientId: COMMUNITY_CLIENT_ID,
        scope: COMMUNITY_SCOPE,
        options: { allowLoopbackHttp: allowsLoopbackHttp(), fetchFn: options.fetchFn },
      },
      step,
    )
    return transitionOf(result)
  }

  export async function submitCredentials(
    signal: AuthMode.Signal,
    input: { readonly email: string; readonly password: string },
    options: SubmitOptions = {},
  ): Promise<Transition> {
    const parsed = Credentials.safeParse(input)
    if (!parsed.success) {
      reportFailure(options, "invalid_input")
      return { kind: "credentials", message: MISSING_MESSAGE }
    }
    try {
      return await run(
        signal,
        { kind: "password", username: parsed.data.email, password: parsed.data.password },
        options,
      )
    } catch (error) {
      reportFailure(options, failureCode(error))
      return { kind: "credentials", message: failureMessage(error) }
    }
  }

  export async function submitNewPassword(
    signal: AuthMode.Signal,
    input: PasswordChange,
    options: SubmitOptions = {},
  ): Promise<Transition> {
    if (input.newPassword !== input.confirmPassword) {
      return { kind: "change_password", authSession: input.authSession, message: MISMATCH_MESSAGE }
    }
    try {
      return await run(
        signal,
        { kind: "password_change", authSession: input.authSession, newPassword: input.newPassword },
        options,
      )
    } catch (error) {
      reportFailure(options, failureCode(error))
      return { kind: "change_password", authSession: input.authSession, message: failureMessage(error) }
    }
  }

  export function returnPath(raw: string | null | undefined, origin: string): string {
    if (!raw || DOUBLE_SLASH.test(raw) || !URL.canParse(raw, origin)) return "/"
    const url = new URL(raw, origin)
    if (url.origin !== origin || url.pathname.startsWith("/login") || url.pathname.startsWith("/auth/")) return "/"
    return `${url.pathname}${url.search}${url.hash}`
  }
}
