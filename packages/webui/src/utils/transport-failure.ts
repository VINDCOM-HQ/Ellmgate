import type { ClientEvents } from "./client-events"

export type TransportFailure = "timeout" | "network"

export function transportFailureOf(error: unknown): TransportFailure | null {
  if (!(error instanceof Error)) return null
  if (error.name === "TimeoutError" || error.name === "AbortError") return "timeout"
  if (error instanceof TypeError) return "network"
  return null
}

export function fetchFailureEvent(error: unknown, callerAborted: boolean): ClientEvents.Report | null {
  if (callerAborted) return null
  const failure = transportFailureOf(error)
  return failure ? { code: "fetch_failed", errorCode: failure } : null
}
