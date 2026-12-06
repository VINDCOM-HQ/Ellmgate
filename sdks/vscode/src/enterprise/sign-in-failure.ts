import { DeviceAuthorization } from "@vindcom/enterprise-core/oidc/device-authorization"
import { RedirectNotForwardable } from "./oidc-loopback-node"
import { CommunitySignIn } from "./community-sign-in"

export namespace SignInFailure {
  const SHOWN: ReadonlySet<string> = new Set([
    DeviceAuthorization.MESSAGES.unsupported,
    DeviceAuthorization.MESSAGES.expired,
    DeviceAuthorization.MESSAGES.denied,
    DeviceAuthorization.MESSAGES.unreachable,
    new RedirectNotForwardable().message,
  ])

  const LOGGABLE_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/

  export function auditReason(error: unknown): string {
    return logLabel(error)
      .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
      .toLowerCase()
  }

  export function logLabel(error: unknown): string {
    if (!(error instanceof Error)) return "unknown"
    return LOGGABLE_NAME.test(error.name) ? error.name : "Error"
  }

  export function text(error: unknown): string | null {
    if (error instanceof CommunitySignIn.Failed) return error.message
    return error instanceof Error && SHOWN.has(error.message) ? error.message : null
  }
}
