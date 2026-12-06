import { AuthorizationChallenge } from "@vindcom/platform-core/auth/authorization-challenge"
import { OAUTH_NO_STORE } from "../oauth-error-response"

export namespace ChallengeResponse {
  type Body = Readonly<Record<string, string>>

  function reply(body: Body, status: number, extra: Record<string, string> = {}): Response {
    return Response.json(body, { status, headers: { ...OAUTH_NO_STORE, ...extra } })
  }

  export function code(authorizationCode: string): Response {
    return reply({ authorization_code: authorizationCode }, 200)
  }

  export function error(code: AuthorizationChallenge.ErrorCode, status = 400): Response {
    return reply({ error: code }, status)
  }

  export function invalidCredentials(): Response {
    return reply(
      { error: "access_denied", error_description: AuthorizationChallenge.INVALID_CREDENTIALS_DESCRIPTION },
      400,
    )
  }

  export function temporaryPasswordExpired(): Response {
    return reply({ error: "access_denied", error_description: AuthorizationChallenge.TEMPORARY_PASSWORD_EXPIRED }, 400)
  }

  export function passwordChangeRequired(authSession: string): Response {
    return reply(
      {
        error: "insufficient_authorization",
        error_description: AuthorizationChallenge.PASSWORD_CHANGE_REQUIRED,
        auth_session: authSession,
      },
      403,
    )
  }

  export function invalidNewPassword(authSession: string, message: string): Response {
    return reply({ error: "invalid_new_password", error_description: message, auth_session: authSession }, 400)
  }

  export function invalidSession(): Response {
    return reply({ error: "invalid_session" }, 400)
  }

  export function rateLimited(retryAfterSeconds: number): Response {
    return reply({ error: "rate_limited" }, 429, { "Retry-After": String(Math.max(1, Math.ceil(retryAfterSeconds))) })
  }
}
