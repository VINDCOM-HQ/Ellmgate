export const DEFAULT_WINDOW_MINUTES = 60
export const MIN_WINDOW_MINUTES = 5
export const MAX_WINDOW_MINUTES = 240

export function resolveBreakGlassWindowMs(rawEnv: string | undefined): number {
  const raw = Number(rawEnv)
  const minutes = Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_WINDOW_MINUTES
  return Math.min(Math.max(minutes, MIN_WINDOW_MINUTES), MAX_WINDOW_MINUTES) * 60_000
}

export type StepUpError = {
  status: 403
  code: "reauthentication_required" | "reauthentication_failed" | "mfa_required"
  message: string
}

export function evaluateArmStepUp(input: {
  authSource: string
  passwordProvided: boolean
  passwordValid: boolean
  hasMfa: boolean
}): StepUpError | null {
  if (input.authSource === "local") {
    if (!input.passwordProvided) {
      return {
        status: 403,
        code: "reauthentication_required",
        message: "Password re-authentication is required to arm RLS break-glass",
      }
    }
    if (!input.passwordValid) {
      return { status: 403, code: "reauthentication_failed", message: "Re-authentication failed" }
    }
    return null
  }
  if (!input.hasMfa) {
    return {
      status: 403,
      code: "mfa_required",
      message: "Multi-factor authentication is required to arm RLS break-glass",
    }
  }
  return null
}

export function isBreakGlassGrantActive(rlsBypassUntil: number | undefined, now: number): boolean {
  return typeof rlsBypassUntil === "number" && now < rlsBypassUntil
}
