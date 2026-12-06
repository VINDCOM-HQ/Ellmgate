import { AppSignIn } from "@vindcom/platform-core/auth/app-sign-in"
import type { AuthorizationChallenge } from "@vindcom/platform-core/auth/authorization-challenge"
import { CommunitySignIn } from "./community-sign-in"
import type { TokenSet } from "./types"
import type { SignInNotice } from "../panel/protocol"

export namespace PanelSignIn {
  export type Notice = SignInNotice

  export type Reply =
    | { readonly kind: "signed_in"; readonly tokens: TokenSet }
    | { readonly kind: "credentials"; readonly notice: Notice }
    | { readonly kind: "password_change"; readonly authSession: string; readonly notice: Notice }

  export type Credentials = { readonly email: string; readonly password: string }
  export type PasswordChange = { readonly authSession: string; readonly newPassword: string }

  const DEFAULT_CLIENT: CommunitySignIn.Client = { discover: AppSignIn.discover, submit: AppSignIn.submit }

  const REFUSAL_CODES: ReadonlyMap<string, Notice> = new Map<string, Notice>([
    [AppSignIn.MESSAGES.insecure, { code: "insecure" }],
    [AppSignIn.MESSAGES.invalid, { code: "invalid_reply" }],
    [AppSignIn.MESSAGES.notAvailable, { code: "not_available" }],
  ])

  function fromResult(result: AppSignIn.Result): Reply {
    switch (result.kind) {
      case "signed_in":
        return { kind: "signed_in", tokens: CommunitySignIn.toTokenSet(result.tokens) }
      case "password_change_required":
        return { kind: "password_change", authSession: result.authSession, notice: { code: result.kind } }
      case "invalid_new_password":
        return {
          kind: "password_change",
          authSession: result.authSession,
          notice: { code: result.kind, rule: result.message },
        }
      case "rate_limited":
        return { kind: "credentials", notice: { code: result.kind, retryAfterSeconds: result.retryAfterSeconds } }
      case "invalid_credentials":
      case "session_expired":
      case "temporary_password_expired":
      case "not_available":
      case "refused":
        return { kind: "credentials", notice: { code: result.kind } }
    }
  }

  function fromError(error: unknown): Reply {
    const known = error instanceof AppSignIn.Refused ? REFUSAL_CODES.get(error.message) : undefined
    return { kind: "credentials", notice: known ?? { code: "unavailable" } }
  }

  async function submit(
    config: CommunitySignIn.Config,
    step: AuthorizationChallenge.Step,
    client: CommunitySignIn.Client,
  ): Promise<Reply> {
    try {
      const endpoints = await client.discover(config.issuer, { allowLoopbackHttp: config.allowLoopbackHttp })
      const attempt: AppSignIn.Attempt = {
        endpoints,
        clientId: config.clientId,
        scope: config.scopes.join(" "),
        options: { allowLoopbackHttp: config.allowLoopbackHttp },
      }
      return fromResult(await client.submit(attempt, step))
    } catch (error) {
      return fromError(error)
    }
  }

  export function password(
    config: CommunitySignIn.Config,
    credentials: Credentials,
    client: CommunitySignIn.Client = DEFAULT_CLIENT,
  ): Promise<Reply> {
    return submit(
      config,
      { kind: "password", username: credentials.email.trim(), password: credentials.password },
      client,
    )
  }

  export function newPassword(
    config: CommunitySignIn.Config,
    change: PasswordChange,
    client: CommunitySignIn.Client = DEFAULT_CLIENT,
  ): Promise<Reply> {
    return submit(
      config,
      { kind: "password_change", authSession: change.authSession, newPassword: change.newPassword },
      client,
    )
  }
}
