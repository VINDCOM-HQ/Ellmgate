import z from "zod"

export namespace AuthorizationChallenge {
  export const PATH = "/api/oidc/authorize-challenge"
  export const METADATA_FIELD = "authorization_challenge_endpoint"
  export const RESPONSE_TYPE = "code"
  export const CODE_CHALLENGE_METHOD = "S256"
  export const MAX_EMAIL_LENGTH = 320
  export const MAX_PASSWORD_INPUT_LENGTH = 1024
  export const MAX_DESCRIPTION_LENGTH = 512
  export const MAX_REPLY_BYTES = 16 * 1024

  export const INVALID_CREDENTIALS_DESCRIPTION = "Invalid credentials"
  export const PASSWORD_CHANGE_REQUIRED = "password_change_required"
  export const TEMPORARY_PASSWORD_EXPIRED = "temporary_password_expired"

  export const ErrorCode = z.enum([
    "invalid_request",
    "invalid_client",
    "unauthorized_client",
    "invalid_scope",
    "access_denied",
    "invalid_session",
    "insufficient_authorization",
    "invalid_new_password",
    "rate_limited",
    "server_error",
  ])
  export type ErrorCode = z.infer<typeof ErrorCode>

  const AuthSession = z
    .string()
    .min(43)
    .max(128)
    .regex(/^[A-Za-z0-9_-]+$/)

  export const SuccessReply = z.strictObject({ authorization_code: z.string().min(1).max(512) })

  export const ErrorReply = z.object({
    error: z.string().regex(/^[a-z_]{1,64}$/),
    error_description: z.string().max(MAX_DESCRIPTION_LENGTH).optional(),
    auth_session: AuthSession.optional(),
  })
  export type ErrorReply = z.infer<typeof ErrorReply>

  export type Credentials = { readonly kind: "password"; readonly username: string; readonly password: string }
  export type PasswordChange = {
    readonly kind: "password_change"
    readonly authSession: string
    readonly newPassword: string
  }
  export type Step = Credentials | PasswordChange

  export type Request = {
    readonly clientId: string
    readonly scope: string
    readonly codeChallenge: string
    readonly step: Step
  }

  export type Outcome =
    | { readonly kind: "code"; readonly authorizationCode: string }
    | { readonly kind: "password_change_required"; readonly authSession: string }
    | { readonly kind: "invalid_new_password"; readonly authSession: string; readonly message: string }
    | { readonly kind: "invalid_credentials" }
    | { readonly kind: "temporary_password_expired" }
    | { readonly kind: "session_expired" }
    | { readonly kind: "rate_limited"; readonly retryAfterSeconds: number }
    | { readonly kind: "not_available" }
    | { readonly kind: "refused"; readonly error: string }

  const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/g
  const DEFAULT_RETRY_AFTER_SECONDS = 60
  const MAX_RETRY_AFTER_SECONDS = 3600

  export function form(request: Request): URLSearchParams {
    const base: Array<[string, string]> = [
      ["client_id", request.clientId],
      ["response_type", RESPONSE_TYPE],
      ["scope", request.scope],
      ["code_challenge", request.codeChallenge],
      ["code_challenge_method", CODE_CHALLENGE_METHOD],
    ]
    const step: Array<[string, string]> =
      request.step.kind === "password"
        ? [
            ["username", request.step.username],
            ["password", request.step.password],
          ]
        : [
            ["auth_session", request.step.authSession],
            ["new_password", request.step.newPassword],
          ]
    return new URLSearchParams([...base, ...step])
  }

  export function retryAfterSeconds(header: string | null): number {
    const parsed = header === null ? Number.NaN : Number.parseInt(header, 10)
    if (!Number.isFinite(parsed) || parsed < 1) return DEFAULT_RETRY_AFTER_SECONDS
    return Math.min(parsed, MAX_RETRY_AFTER_SECONDS)
  }

  export function safeMessage(description: string | undefined): string {
    const cleaned = (description ?? "").replace(CONTROL_CHARACTERS, " ").trim().slice(0, MAX_DESCRIPTION_LENGTH)
    return cleaned.length > 0 ? cleaned : "Choose a different password."
  }

  function parseJson(text: string): unknown {
    try {
      return JSON.parse(text)
    } catch {
      return undefined
    }
  }

  function fromError(reply: ErrorReply): Outcome {
    switch (reply.error) {
      case "insufficient_authorization":
        return reply.auth_session && reply.error_description === PASSWORD_CHANGE_REQUIRED
          ? { kind: "password_change_required", authSession: reply.auth_session }
          : { kind: "refused", error: reply.error }
      case "invalid_new_password":
        return reply.auth_session
          ? {
              kind: "invalid_new_password",
              authSession: reply.auth_session,
              message: safeMessage(reply.error_description),
            }
          : { kind: "refused", error: reply.error }
      case "access_denied":
        return reply.error_description === TEMPORARY_PASSWORD_EXPIRED
          ? { kind: "temporary_password_expired" }
          : { kind: "invalid_credentials" }
      case "invalid_session":
        return { kind: "session_expired" }
      default:
        return { kind: "refused", error: reply.error }
    }
  }

  export function classify(status: number, text: string | null, retryAfter: string | null): Outcome {
    if (status === 429) return { kind: "rate_limited", retryAfterSeconds: retryAfterSeconds(retryAfter) }
    if (status === 404) return { kind: "not_available" }
    const body = text === null ? undefined : parseJson(text)
    if (status === 200) {
      const success = SuccessReply.safeParse(body)
      return success.success
        ? { kind: "code", authorizationCode: success.data.authorization_code }
        : { kind: "refused", error: "invalid_reply" }
    }
    const failure = ErrorReply.safeParse(body)
    return failure.success ? fromError(failure.data) : { kind: "refused", error: "invalid_reply" }
  }
}
