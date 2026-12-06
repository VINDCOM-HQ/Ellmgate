import { decodeJwtPayload } from "#lib/server/jwt-decode.ts"

export const SSO_REAUTH_MAX_AGE_MS = 5 * 60 * 1000
const CLOCK_SKEW_MS = 60 * 1000

export type OwnerStepUpError = {
  readonly status: 400 | 403
  readonly code: "password_required" | "reauth_failed" | "reauth_required"
  readonly message: string
}

export function ssoAuthenticatedAtMs(session: { readonly idpToken: string; readonly createdAt: number }): number {
  try {
    const authTime = decodeJwtPayload(session.idpToken).auth_time
    if (typeof authTime === "number" && Number.isFinite(authTime)) return authTime * 1000
  } catch {
    return session.createdAt
  }
  return session.createdAt
}

export function evaluateOwnerStepUp(input: {
  readonly authSource: string
  readonly passwordProvided: boolean
  readonly passwordValid: boolean
  readonly authenticatedAtMs: number | null
  readonly nowMs: number
}): OwnerStepUpError | null {
  if (input.authSource === "local") {
    if (!input.passwordProvided) {
      return { status: 400, code: "password_required", message: "Re-enter your password to confirm this action." }
    }
    return input.passwordValid ? null : { status: 403, code: "reauth_failed", message: "Re-authentication failed." }
  }
  const authenticatedAt = input.authenticatedAtMs
  const fresh =
    authenticatedAt !== null &&
    authenticatedAt <= input.nowMs + CLOCK_SKEW_MS &&
    input.nowMs - authenticatedAt <= SSO_REAUTH_MAX_AGE_MS
  return fresh
    ? null
    : {
        status: 403,
        code: "reauth_required",
        message: "Sign out and sign in again, then retry within five minutes.",
      }
}
