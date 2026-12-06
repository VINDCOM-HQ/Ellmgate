const TEARDOWN_SIGNATURES = /request cancel+ed|resource id \d+ not found|body (?:has been|was) dropped/i

function nonEmptyText(value: unknown): boolean {
  return typeof value === "string" && value.length > 0
}

function isFeaturelessObject(value: object): boolean {
  const shape = value as { stack?: unknown; message?: unknown }
  return !nonEmptyText(shape.stack) && !nonEmptyText(shape.message)
}

export function isStreamTeardownNoise(reason: unknown): boolean {
  if (typeof reason === "string") return TEARDOWN_SIGNATURES.test(reason)
  if (reason instanceof Error) return TEARDOWN_SIGNATURES.test(reason.message)
  if (typeof reason === "object" && reason !== null) return isFeaturelessObject(reason)
  return false
}

export function silenceStreamTeardownRejections(target: Window): void {
  target.addEventListener("unhandledrejection", (event) => {
    if (isStreamTeardownNoise(event.reason)) event.preventDefault()
  })
}
