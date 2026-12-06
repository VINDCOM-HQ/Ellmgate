const SESSION_EXPIRY_CODES: ReadonlySet<string> = new Set([
  "unauthorized",
  "token_expired",
  "token_lifetime_exceeded",
  "session_expired",
  "reauthentication_required",
  "invalid_token",
  "invalid_dpop_proof",
  "device_proof_invalid",
])

export function isSessionExpiryCode(code: string | null | undefined): boolean {
  return typeof code === "string" && SESSION_EXPIRY_CODES.has(code)
}

export class SessionExpiredError extends Error {
  constructor(public readonly code: string) {
    super("Your session has expired. Sign in again to continue.")
    this.name = "SessionExpiredError"
  }
}
