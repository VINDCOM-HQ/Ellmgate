import { UpnMismatch } from "@vindcom/platform-core/security/upn-mismatch"
import { ClientAudit } from "./client-audit"
import type { EnterpriseState } from "./types"

export type SignInMethod = "pkce" | "device_code" | "password"

export type AuditRecorder = (kind: ClientAudit.Kind, reason?: string) => void

export function signedInEvents(state: EnterpriseState): readonly ClientAudit.Kind[] {
  const mismatch =
    state.userEmail.length > 0 &&
    state.hostname.length > 0 &&
    UpnMismatch.detect(state.hostname, state.userEmail, state.userDisplayName)
  return mismatch ? ["login_success", "upn_hostname_mismatch"] : ["login_success"]
}

export function recordSignIn(
  state: EnterpriseState,
  method: SignInMethod,
  record: AuditRecorder = ClientAudit.record,
): void {
  for (const kind of signedInEvents(state)) record(kind, kind === "login_success" ? method : undefined)
}
