import z from "zod"
import { AppSignIn } from "@vindcom/platform-core/auth/app-sign-in"
import type { AuthorizationChallenge } from "@vindcom/platform-core/auth/authorization-challenge"
import { CommunityToken } from "@vindcom/platform-core/auth/community-token"
import type { TokenSet } from "./types"

export namespace CommunitySignIn {
  export const LOCAL_PROVIDER = "local"
  const MAX_ATTEMPTS = 5
  const Email = z.string().trim().min(3).max(320).email()

  export class Failed extends Error {
    constructor(message: string) {
      super(message)
      this.name = "CommunitySignInFailed"
    }
  }

  export class Cancelled extends Error {
    constructor() {
      super("Sign-in was cancelled.")
      this.name = "CommunitySignInCancelled"
    }
  }

  export type InputRequest = {
    readonly title: string
    readonly prompt: string
    readonly password: boolean
    readonly value?: string
    readonly validate?: (value: string) => string | null
  }

  export type Prompts = {
    readonly input: (request: InputRequest) => Promise<string | undefined>
  }

  export type Config = {
    readonly issuer: string
    readonly clientId: string
    readonly scopes: readonly string[]
    readonly allowLoopbackHttp: boolean
  }

  export type Client = {
    readonly discover: typeof AppSignIn.discover
    readonly submit: typeof AppSignIn.submit
  }

  const DEFAULT_CLIENT: Client = { discover: AppSignIn.discover, submit: AppSignIn.submit }

  const TITLE = "Sign in to Ellmgate"
  const CHANGE_TITLE = "Choose a new password"

  export function isCommunity(provider: string | undefined): boolean {
    return provider === LOCAL_PROVIDER
  }

  export function toTokenSet(tokens: CommunityToken.TokenSet): TokenSet {
    return {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresAt: tokens.expiresAt * 1000,
      ...(tokens.idToken ? { idToken: tokens.idToken } : {}),
      ...(tokens.scope ? { scope: tokens.scope } : {}),
    }
  }

  async function ask(prompts: Prompts, request: InputRequest): Promise<string> {
    const value = await prompts.input(request)
    if (value === undefined) throw new Cancelled()
    return value
  }

  function emailProblem(value: string): string | null {
    return Email.safeParse(value).success ? null : "Enter the email address you sign in with."
  }

  type Credentials = { readonly email: string; readonly notice: string | null }

  async function credentials(prompts: Prompts, previous: Credentials): Promise<AuthorizationChallenge.Credentials> {
    const email = await ask(prompts, {
      title: TITLE,
      prompt: previous.notice ?? "Email address",
      password: false,
      value: previous.email,
      validate: emailProblem,
    })
    const password = await ask(prompts, {
      title: TITLE,
      prompt: "Password",
      password: true,
      validate: (value) => (value.length > 0 ? null : "Enter your password."),
    })
    return { kind: "password", username: email.trim(), password }
  }

  async function newPassword(prompts: Prompts, notice: string): Promise<string> {
    const chosen = await ask(prompts, { title: CHANGE_TITLE, prompt: notice, password: true })
    await ask(prompts, {
      title: CHANGE_TITLE,
      prompt: "Type the new password again",
      password: true,
      validate: (value) => (value === chosen ? null : "The two passwords do not match."),
    })
    return chosen
  }

  type Step = { readonly step: AuthorizationChallenge.Step; readonly email: string }

  type Continuing = Extract<
    AppSignIn.Result,
    { readonly kind: "password_change_required" | "invalid_new_password" | "invalid_credentials" | "session_expired" }
  >

  function continuing(result: AppSignIn.Result): result is Continuing {
    return (
      result.kind === "password_change_required" ||
      result.kind === "invalid_new_password" ||
      result.kind === "invalid_credentials" ||
      result.kind === "session_expired"
    )
  }

  async function nextStep(prompts: Prompts, result: Continuing, email: string): Promise<Step> {
    if (result.kind === "password_change_required" || result.kind === "invalid_new_password") {
      const chosen = await newPassword(prompts, AppSignIn.message(result))
      return { step: { kind: "password_change", authSession: result.authSession, newPassword: chosen }, email }
    }
    const step = await credentials(prompts, { email, notice: AppSignIn.message(result) })
    return { step, email: step.username }
  }

  async function run(attempt: AppSignIn.Attempt, prompts: Prompts, client: Client, first: Step): Promise<TokenSet> {
    const loop = async (current: Step, remaining: number): Promise<TokenSet> => {
      const result = await client.submit(attempt, current.step)
      if (result.kind === "signed_in") return toTokenSet(result.tokens)
      if (!continuing(result) || remaining <= 1) throw new Failed(AppSignIn.message(result))
      return loop(await nextStep(prompts, result, current.email), remaining - 1)
    }
    return loop(first, MAX_ATTEMPTS)
  }

  async function endpoints(config: Config, client: Client): Promise<AppSignIn.Endpoints> {
    try {
      return await client.discover(config.issuer, { allowLoopbackHttp: config.allowLoopbackHttp })
    } catch (error) {
      if (error instanceof AppSignIn.Refused) throw new Failed(error.message)
      throw new Failed(AppSignIn.MESSAGES.unavailable)
    }
  }

  export async function signIn(config: Config, prompts: Prompts, client: Client = DEFAULT_CLIENT): Promise<TokenSet> {
    const found = await endpoints(config, client)
    const attempt: AppSignIn.Attempt = {
      endpoints: found,
      clientId: config.clientId,
      scope: config.scopes.join(" "),
      options: { allowLoopbackHttp: config.allowLoopbackHttp },
    }
    const step = await credentials(prompts, { email: "", notice: null })
    try {
      return await run(attempt, prompts, client, { step, email: step.username })
    } catch (error) {
      if (error instanceof Failed || error instanceof Cancelled) throw error
      if (error instanceof AppSignIn.Refused) throw new Failed(error.message)
      throw new Failed(AppSignIn.MESSAGES.unavailable)
    }
  }

  export type Refresher = {
    readonly discover: typeof AppSignIn.discover
    readonly refresh: typeof CommunityToken.refreshTokens
  }

  const DEFAULT_REFRESHER: Refresher = { discover: AppSignIn.discover, refresh: CommunityToken.refreshTokens }

  export async function refresh(
    config: Config,
    previous: TokenSet,
    refresher: Refresher = DEFAULT_REFRESHER,
  ): Promise<TokenSet> {
    const found = await refresher.discover(config.issuer, { allowLoopbackHttp: config.allowLoopbackHttp })
    const refreshed = await refresher.refresh(found.tokenEndpoint, config.clientId, previous.refreshToken)
    return toTokenSet({ ...refreshed, idToken: refreshed.idToken ?? previous.idToken })
  }

  export type Revoker = {
    readonly discover: typeof AppSignIn.discover
    readonly revoke: typeof CommunityToken.revokeRefreshToken
  }

  const DEFAULT_REVOKER: Revoker = { discover: AppSignIn.discover, revoke: CommunityToken.revokeRefreshToken }

  export async function revoke(
    config: Config,
    refreshToken: string,
    revoker: Revoker = DEFAULT_REVOKER,
  ): Promise<boolean> {
    try {
      const found = await revoker.discover(config.issuer, { allowLoopbackHttp: config.allowLoopbackHttp })
      return await revoker.revoke({ endpoint: found.revocationEndpoint, clientId: config.clientId, refreshToken })
    } catch {
      return false
    }
  }
}
