import { GatewayRequestError } from "@/api/gateway-client"
import { GatewayUrlMissingError } from "@/config/gateway-url"
import { GatewayFailureError, type GatewayFailureCode } from "./gateway-failure"
import { isSessionExpiryCode, SessionExpiredError } from "./session-expiry"
import { transportFailureOf } from "./transport-failure"
import type { ClientEvents } from "./client-events"
import { httpStatusView } from "./http-status-view"

export type BoundaryErrorSummary = {
  title: string
  description: string
  headline: string
  detail: string | null
  sessionExpired: boolean
  action: BoundaryAction
}

export type BoundaryAction = "sign_in" | "reload"

type BoundaryKind = "config" | "unreachable" | "session_expired" | "forbidden" | "server_error" | "unexpected"

export function extractBoundaryErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message
  if (typeof err === "string") return err
  return "Unknown error"
}

function gatewayHostLabel(gatewayUrl: string | null | undefined): string | null {
  if (!gatewayUrl) return null
  try {
    return new URL(gatewayUrl).host
  } catch {
    return null
  }
}

function failureKind(code: GatewayFailureCode): BoundaryKind {
  switch (code) {
    case "gateway_no_response":
    case "gateway_stalled":
    case "gateway_unreachable":
      return "unreachable"
    case "token_expired":
      return "session_expired"
    default:
      return "unexpected"
  }
}

function requestKind(error: GatewayRequestError): BoundaryKind {
  if (isSessionExpiryCode(error.code)) return "session_expired"
  if (error.status === 403) return "forbidden"
  if (error.status >= 500) return "server_error"
  return "unexpected"
}

function boundaryKind(err: unknown): BoundaryKind {
  if (err instanceof GatewayUrlMissingError) return "config"
  if (err instanceof SessionExpiredError) return "session_expired"
  if (err instanceof GatewayFailureError) return failureKind(err.code)
  if (err instanceof GatewayRequestError) return requestKind(err)
  return transportFailureOf(err) ? "unreachable" : "unexpected"
}

type SummaryCopy = Omit<BoundaryErrorSummary, "detail" | "action">

function statusSummary(status: number): Omit<BoundaryErrorSummary, "detail"> {
  const view = httpStatusView(status)
  return {
    title: view.title,
    description: view.description,
    headline: `Error ${view.status}`,
    sessionExpired: false,
    action: view.action === "sign_in" ? "sign_in" : "reload",
  }
}

function summaryFor(kind: BoundaryKind, host: string | null): SummaryCopy {
  switch (kind) {
    case "config":
      return {
        title: "Gateway not configured",
        description: "Set VITE_ELLMGATE_GATEWAY_URL to the inference gateway base URL, then reload.",
        headline: "Missing gateway URL",
        sessionExpired: false,
      }
    case "unreachable":
      return {
        title: "Can't reach the gateway",
        description: `The inference gateway${host ? ` at ${host}` : ""} is not responding. Make sure it is running, then reload.`,
        headline: "Connection failed",
        sessionExpired: false,
      }
    case "session_expired":
      return {
        title: "Session expired",
        description: "Your sign-in has expired. Taking you back to sign in…",
        headline: "Not authorised",
        sessionExpired: true,
      }
    case "forbidden":
      return {
        title: "Not authorised",
        description: "You don't have access to this resource. Sign in again if this is unexpected.",
        headline: "Access denied",
        sessionExpired: false,
      }
    case "server_error":
      return {
        title: "Gateway error",
        description: `The inference gateway${host ? ` (${host})` : ""} returned an error. Retry in a moment or contact your administrator.`,
        headline: "Server error",
        sessionExpired: false,
      }
    case "unexpected":
      return {
        title: "Something went wrong",
        description: "An unexpected error occurred. Reload and try again.",
        headline: "Unexpected error",
        sessionExpired: false,
      }
  }
}

export function summariseBoundaryError(
  err: unknown,
  options?: { gatewayUrl?: string | null; includeDetail?: boolean },
): BoundaryErrorSummary {
  const kind = boundaryKind(err)
  const summary =
    err instanceof GatewayRequestError && kind !== "session_expired"
      ? statusSummary(err.status)
      : { ...summaryFor(kind, gatewayHostLabel(options?.gatewayUrl)), action: "reload" as const }
  return { ...summary, detail: options?.includeDetail ? extractBoundaryErrorMessage(err) : null }
}

const BUILTIN_ERROR_CODES: ReadonlyMap<string, string> = new Map([
  ["TypeError", "type_error"],
  ["RangeError", "range_error"],
  ["ReferenceError", "reference_error"],
  ["SyntaxError", "syntax_error"],
  ["URIError", "uri_error"],
  ["EvalError", "eval_error"],
])

function unreachableCode(err: unknown): string {
  if (err instanceof GatewayFailureError) return err.code
  return transportFailureOf(err) ?? "network"
}

function unexpectedCode(err: unknown): string {
  const name = err instanceof Error ? err.name : ""
  return BUILTIN_ERROR_CODES.get(name) ?? "unexpected"
}

export function boundaryClientEvent(err: unknown): ClientEvents.Report {
  const kind = boundaryKind(err)
  if (kind === "unreachable") return { code: "gateway_unreachable", errorCode: unreachableCode(err) }
  if (kind === "unexpected") return { code: "boundary_error", errorCode: unexpectedCode(err) }
  return { code: "boundary_error", errorCode: kind }
}
