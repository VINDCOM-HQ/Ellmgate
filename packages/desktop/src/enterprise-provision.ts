import z from "zod"
import type { Reauthentication } from "@vindcom/platform-core/auth/reauthentication"
import { clientHeaderValue } from "@ellmgate-ai/sdk"
import { engineErrorOf } from "@ellmgate-ai/sdk/engine-http"
import { EngineProvision } from "@vindcom/platform-core/enrollment/engine-provision"
import type { SessionEndCode, SignInFailure, SignInPrompt } from "./bindings"
import { withSidecarAuth } from "./host/sidecar-auth"
import type { SidecarEndpoint } from "./shell/server-gate"

export function provisionMessageKey(reason: EngineProvision.BlockReason) {
  return `desktop.provision.error.${reason}` as const
}

const POLICY_UPDATE_REQUIRED = "engine_update_required"

export function provisionBlockedLine(
  reason: EngineProvision.BlockReason,
  failure: EngineProvision.Failure | null,
): string {
  const cause = failure ? ` cause=${EngineProvision.describeFailure(failure)}` : ""
  return `syncAndStartServices: engine provisioning blocked: reason=${reason}${cause}`
}

export function provisionFailureKey(reason: EngineProvision.BlockReason, answer: EngineProvision.Answer | null) {
  const refusal = answer ? engineErrorOf(answer.status, answer.body) : undefined
  return refusal?.code === POLICY_UPDATE_REQUIRED ? ("update.required.body" as const) : provisionMessageKey(reason)
}

const CONSOLE_REASONS = ["other_deployment", "device_not_recognised", "config_unverified", "revoked"] as const
type ConsoleReason = (typeof CONSOLE_REASONS)[number]

function namesConsole(reason: EngineProvision.BlockReason): reason is ConsoleReason {
  return CONSOLE_REASONS.some((named) => named === reason)
}

export type ProvisionFailure =
  | { readonly key: ReturnType<typeof provisionFailureKey> }
  | { readonly key: `desktop.provision.error.${ConsoleReason}_at`; readonly params: { readonly host: string } }

export function provisionFailure(
  blocked: { readonly reason: EngineProvision.BlockReason; readonly consoleHost?: string },
  answer: EngineProvision.Answer | null,
): ProvisionFailure {
  const { reason, consoleHost } = blocked
  if (consoleHost && namesConsole(reason)) {
    return { key: `desktop.provision.error.${reason}_at`, params: { host: consoleHost } }
  }
  return { key: provisionFailureKey(reason, answer) }
}

export function desktopEngineTarget(
  transport: typeof globalThis.fetch,
  sidecar: SidecarEndpoint,
  version: string,
  development?: boolean,
) {
  return {
    endpoint: { baseUrl: sidecar.url, clientHeader: desktopClientHeader(version) },
    fetch: withSidecarAuth(transport, () => sidecar, development),
  }
}

export function desktopClientHeader(version: string): string {
  return clientHeaderValue({ type: "desktop", version })
}

export function signInPrompt(freshSignInRequired: boolean): SignInPrompt {
  return freshSignInRequired ? "fresh" : "standard"
}

const FAILURE_CODES = [
  "engine_unavailable",
  "no_console",
  "not_configured",
  "unreachable",
  "ports_busy",
  "browser_unavailable",
  "cancelled",
  "sign_in_rejected",
  "not_signed_in",
  "keystore_unavailable",
  "enrollment_revoked",
  "enrolled_device_required",
  "deployment_mismatch",
  "untrusted_console",
  "console_misconfigured",
  "insecure_console",
  "console_mismatch",
  "console_invalid_response",
  "identity_changed",
  "session_expired",
  "reauthentication_required",
  "password_required",
  "trust_store_set_aside",
  "enrolled_console_mismatch",
  "machine_policy_invalid",
  "device_not_recognised",
] as const satisfies readonly SignInFailure[]

const FailureCode = z.enum(FAILURE_CODES)

export type FailureCode = SignInFailure | "unknown"

export function signInFailureCode(thrown: unknown): FailureCode {
  const parsed = FailureCode.safeParse(thrown)
  return parsed.success ? parsed.data : "unknown"
}

const FAILURE_MESSAGES: Readonly<Record<FailureCode, string>> = {
  engine_unavailable: "The Ellmgate engine is not running. Restart Ellmgate and try again.",
  no_console: "This device is not enrolled with an admin console.",
  not_configured: "Sign-in is not set up for this organisation. Contact your administrator.",
  unreachable: "Could not reach the admin console to sign in. Check that it is running, then try again.",
  ports_busy: "Every local sign-in port (19284 to 19286) is in use. Close other Ellmgate sign-ins and try again.",
  browser_unavailable: "Your browser could not be opened for sign-in.",
  cancelled: "Sign-in was cancelled or did not finish. Try again.",
  sign_in_rejected: "Your organisation's sign-in provider did not accept this sign-in. Try again.",
  not_signed_in: "Sign in again to continue.",
  keystore_unavailable: "The secure credential store is unavailable.",
  enrollment_revoked: "This device's enrolment was revoked by your administrator. Ask IT to re-enrol it.",
  enrolled_device_required: "This organisation requires an enrolled device. Ask IT to enrol this device.",
  deployment_mismatch:
    "This device is enrolled with a different Ellmgate deployment. Ask your IT administrator to re-enrol it for this organisation.",
  device_not_recognised:
    "Your organisation's admin console does not recognise this device's enrolment. The device may have been unenrolled, or the console was replaced by a different deployment. Ask your IT administrator to re-enrol it for this organisation.",
  untrusted_console:
    "This device does not trust the admin console's signing key. If the admin console was replaced or reinstalled, this device is still enrolled with the old deployment. Ask your IT administrator to re-enrol it for this organisation.",
  console_misconfigured:
    "The admin console address configured on this device is not valid for this Ellmgate build. Ask IT to check the console address.",
  insecure_console: "The admin console address must use HTTPS. Ask IT to check the console address.",
  console_mismatch:
    "The admin console's sign-in settings name a different admin console address. Ask IT to check the admin console's public address.",
  console_invalid_response: "The admin console sent a response this device could not use. Try again, or ask IT.",
  identity_changed: "Restart Ellmgate to sign in with a different account.",
  session_expired: "Your session has expired. Sign in again to continue.",
  reauthentication_required: "A fresh sign-in is needed. Sign in again to continue.",
  password_required: "Sign in with your email and password.",
  enrolled_console_mismatch:
    "This device is enrolled with a different admin console than the one Ellmgate is set to use. Enrol this device with that admin console, or ask IT to check the admin console address.",
  machine_policy_invalid: "The machine enrolment policy on this device cannot be used. Ask IT.",
  trust_store_set_aside:
    "This device's local trust data could not be opened and was set aside, so Ellmgate no longer trusts the admin console. Enrol this device with the admin console again, or ask IT.",
  unknown: "Sign-in could not be completed. Try again.",
}

export function signInFailureMessage(code: FailureCode): string {
  return FAILURE_MESSAGES[code]
}

export function sessionEndOutcomeCode(code: SessionEndCode): Reauthentication.Code {
  return code === "reauthentication_required" ? "reauthentication_required" : "session_expired"
}
