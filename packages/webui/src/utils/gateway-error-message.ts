import { CONTEXT_OVERFLOW_CODE, CONTEXT_OVERFLOW_MESSAGE } from "./context-governance"
import { QuotaExceededError, quotaExceededMessage } from "./quota-error"
import { AccountSuspendedError } from "./account-suspended"
import { GATEWAY_FAILURE_MESSAGES, GatewayFailureError } from "./gateway-failure"
import { GatewayRefusalError } from "./gateway-refusal"

const TRANSPORT_FAILURES: Record<string, string> = {
  sse_idle_timeout: GATEWAY_FAILURE_MESSAGES.gateway_stalled,
  sse_no_body: GATEWAY_FAILURE_MESSAGES.gateway_unreachable,
}

export function codeFromError(e: unknown): string | null {
  if (e instanceof GatewayFailureError || e instanceof GatewayRefusalError) return e.code
  return null
}

export function messageFromError(e: unknown): string {
  if (e instanceof QuotaExceededError) return quotaExceededMessage(e.limit)
  if (e instanceof AccountSuspendedError) return e.message
  if (e instanceof GatewayFailureError) return e.message
  if (e instanceof GatewayRefusalError) return e.message
  if (e instanceof Error) {
    const transport = TRANSPORT_FAILURES[e.message]
    if (transport) return transport
    if (e.message === CONTEXT_OVERFLOW_CODE) {
      return CONTEXT_OVERFLOW_MESSAGE
    }
    if (e.message === "sse_http_400") {
      return "The request was rejected. Check MCP integrations, model selection, and attachments, then try again."
    }
    if (e.message.startsWith("sse_http_")) {
      return "Chat request failed. Please try again."
    }
    return e.message
  }
  if (typeof e === "string") return e
  return "Request failed"
}
