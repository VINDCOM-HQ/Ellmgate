import {
  DeviceBootstrapRefusalCode,
  DeviceBootstrapUnreachableError,
} from "@vindcom/platform-core/api/device-bootstrap"
import type { ClientEvents } from "@/utils/client-events"

export class BootstrapRefusal extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
  ) {
    super("The admin console refused the bootstrap request")
    this.name = "BootstrapRefusal"
  }
}

export type BootstrapFailure = {
  readonly status: number | null
  readonly code: DeviceBootstrapRefusalCode | null
  readonly unreachable: boolean
}

export type BootstrapFailureSummary = {
  readonly title: string
  readonly description: string
  readonly headline: string
  readonly status: number | null
  readonly detail: string | null
}

const UNREACHABLE_ERROR_NAMES: ReadonlySet<string> = new Set(["AbortError", "TimeoutError"])

function closedCode(code: string | null): DeviceBootstrapRefusalCode | null {
  const parsed = DeviceBootstrapRefusalCode.safeParse(code)
  return parsed.success ? parsed.data : null
}

function isUnreachable(error: unknown): boolean {
  if (error instanceof DeviceBootstrapUnreachableError || error instanceof TypeError) return true
  return error instanceof Error && UNREACHABLE_ERROR_NAMES.has(error.name)
}

export function bootstrapFailureOf(error: unknown): BootstrapFailure {
  if (error instanceof BootstrapRefusal)
    return { status: error.status, code: closedCode(error.code), unreachable: false }
  return { status: null, code: null, unreachable: isUnreachable(error) }
}

type FriendlyText = { readonly headline: string; readonly description: string }

const ENROLLED_DEVICE_TEXT: FriendlyText = {
  headline: "Enrolled device required",
  description:
    "Your organisation only allows enrolled devices to open this workspace. Use an enrolled device or ask your administrator.",
}

const SESSION_EXPIRED_TEXT: FriendlyText = {
  headline: "Session expired",
  description: "Your sign-in has expired. Sign in again to continue.",
}

const CODE_TEXT: Partial<Readonly<Record<DeviceBootstrapRefusalCode, FriendlyText>>> = {
  account_suspended: {
    headline: "Account suspended",
    description: "Your account has been suspended by your organisation. Contact your administrator.",
  },
  license_required: {
    headline: "Licence required",
    description: "This workspace needs a licence that isn't active. Contact your administrator.",
  },
  enrolled_device_required: ENROLLED_DEVICE_TEXT,
  device_proof_failed: ENROLLED_DEVICE_TEXT,
  mak_required: ENROLLED_DEVICE_TEXT,
  session_expired: SESSION_EXPIRED_TEXT,
  reauthentication_required: SESSION_EXPIRED_TEXT,
}

function friendlyFor(failure: BootstrapFailure): FriendlyText {
  const byCode = failure.code ? CODE_TEXT[failure.code] : undefined
  if (byCode) return byCode
  const status = failure.status
  if (status === 429) {
    return {
      headline: "Rate limit exceeded",
      description:
        "The Admin Console is throttling bootstrap requests. Wait a moment and retry — no user action is required.",
    }
  }
  if (status === 401 || status === 403) {
    return {
      headline: "Not authorised",
      description: "Your session isn't allowed to load this workspace. Sign in again to refresh credentials.",
    }
  }
  if (status === 404) {
    return {
      headline: "Workspace not found",
      description:
        "The Admin Console doesn't recognise this deployment. Check the configured URL with your administrator.",
    }
  }
  if (status !== null && status >= 500) {
    return {
      headline: "Admin Console unavailable",
      description:
        "The server reported an error while loading your workspace. It should recover automatically — retry in a moment.",
    }
  }
  if (failure.unreachable) {
    return {
      headline: "Can't reach the Admin Console",
      description: "We couldn't contact the Admin Console. Check your network connection and retry.",
    }
  }
  return {
    headline: "Unexpected error",
    description:
      "Something went wrong while loading your workspace. Retry — if it persists, share the detail below with your administrator.",
  }
}

function bootstrapErrorCode(failure: BootstrapFailure): string {
  if (failure.code) return failure.code
  if (failure.unreachable) return "unreachable"
  if (failure.status === null) return "unexpected"
  return failure.status >= 500 ? "server_error" : "client_error"
}

export function bootstrapClientEvent(failure: BootstrapFailure): ClientEvents.Report {
  return { code: "bootstrap_failed", errorCode: bootstrapErrorCode(failure) }
}

export function summariseBootstrapFailure(failure: BootstrapFailure | null): BootstrapFailureSummary {
  if (!failure) {
    return {
      title: "Enterprise authentication failed",
      description: "We couldn't verify your session.",
      headline: "Unknown error",
      status: null,
      detail: null,
    }
  }
  const friendly = friendlyFor(failure)
  return {
    title: "Enterprise authentication paused",
    description: friendly.description,
    headline: friendly.headline,
    status: failure.status,
    detail: failure.code ? `Error code: ${failure.code}` : null,
  }
}
