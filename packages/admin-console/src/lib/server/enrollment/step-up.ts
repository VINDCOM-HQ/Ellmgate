import { decodeJwtPayload } from "#lib/server/jwt-decode.ts"

export const STEP_UP_MAX_AGE_SECONDS = 300

export type StepUpInput = {
  readonly isOwner: boolean
  readonly hasSession: boolean
  readonly authSource: string
  readonly passwordProvided: boolean
  readonly passwordValid: boolean
  readonly authTimeSeconds: number | null
  readonly sessionCreatedAtSeconds: number | null
  readonly nowSeconds: number
}

export type StepUpRefusal = {
  readonly status: 400 | 403
  readonly code:
    | "owner_required"
    | "session_required"
    | "password_required"
    | "reauthentication_failed"
    | "recent_sign_in_required"
  readonly message: string
}

export type StepUpWording = {
  readonly session: string
  readonly owner: string
  readonly password: string
}

export const REVOKE_ALL_WORDING: StepUpWording = {
  session: "Revoking every device requires an interactive session",
  owner: "Only the owner can revoke every device",
  password: "Enter your password to revoke every device",
}

export const DISABLE_ENROLLED_DEVICE_WORDING: StepUpWording = {
  session: "Turning off Require enrolled device requires an interactive session",
  owner: "Only the owner can turn off Require enrolled device",
  password: "Enter your password to turn off Require enrolled device",
}

export const REPORT_ENROLLED_DEVICE_WORDING: StepUpWording = {
  session: "Moving Require enrolled device from enforce to report requires an interactive session",
  owner: "Only the owner can move Require enrolled device from enforce to report",
  password: "Enter your password to move Require enrolled device from enforce to report",
}

export const CHANGE_WEBUI_CLIENT_WORDING: StepUpWording = {
  session: "Changing the WebUI client ID while Require enrolled device is on requires an interactive session",
  owner: "Only the owner can change the WebUI client ID while Require enrolled device is on",
  password: "Enter your password to change the WebUI client ID",
}

export const WIDEN_ATTESTATION_WINDOW_WORDING: StepUpWording = {
  session: "Widening the attestation window requires an interactive session",
  owner: "Only the owner can widen the attestation window",
  password: "Enter your password to widen the attestation window",
}

export function evaluateOwnerStepUp(input: StepUpInput, wording: StepUpWording): StepUpRefusal | null {
  if (!input.hasSession) {
    return { status: 403, code: "session_required", message: wording.session }
  }
  if (!input.isOwner) {
    return { status: 403, code: "owner_required", message: wording.owner }
  }
  if (input.authSource === "local") {
    if (!input.passwordProvided) {
      return { status: 400, code: "password_required", message: wording.password }
    }
    return input.passwordValid
      ? null
      : { status: 403, code: "reauthentication_failed", message: "Re-authentication failed" }
  }
  const signedInAt = input.authTimeSeconds ?? input.sessionCreatedAtSeconds
  const age = signedInAt === null ? null : input.nowSeconds - signedInAt
  if (age === null || age < -60 || age > STEP_UP_MAX_AGE_SECONDS) {
    return {
      status: 403,
      code: "recent_sign_in_required",
      message: "Sign out and sign in again with your identity provider, then retry within five minutes",
    }
  }
  return null
}

export function evaluateRevokeAllStepUp(input: StepUpInput): StepUpRefusal | null {
  return evaluateOwnerStepUp(input, REVOKE_ALL_WORDING)
}

export function sessionAuthTime(idpToken: string | undefined | null): number | null {
  if (!idpToken) return null
  try {
    const claim = decodeJwtPayload(idpToken).auth_time
    return typeof claim === "number" && Number.isInteger(claim) && claim > 0 ? claim : null
  } catch {
    return null
  }
}

export function sessionCreatedAtSeconds(session: { readonly createdAt: number } | null | undefined): number | null {
  if (!session || !Number.isFinite(session.createdAt) || session.createdAt <= 0) return null
  return Math.floor(session.createdAt / 1000)
}
