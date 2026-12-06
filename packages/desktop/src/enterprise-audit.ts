import { commands, type AuditEvent, type SignInState } from "./bindings"
import type { FailureCode } from "./enterprise-provision"
import { invokeChecked } from "./ipc-error"

export function loginFailureEvent(failure: FailureCode): AuditEvent {
  return { action: "login_failure", failure: failure === "unknown" ? null : failure }
}

export async function auditEvent(event: AuditEvent): Promise<void> {
  await invokeChecked(() => commands.recordAuditEvent(event))
}

export function recordSignedInUser(state: SignInState): void {
  const identity = { email: state.email ?? "", displayName: state.displayName ?? "" }
  const holder = globalThis as { __ellmgateEnterpriseUser?: typeof identity }
  holder.__ellmgateEnterpriseUser = identity
  globalThis.dispatchEvent(new CustomEvent("ellmgate:enterprise-user", { detail: identity }))
}
