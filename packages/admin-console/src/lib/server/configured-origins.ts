import { logger } from "#lib/server/server-logger.ts"

const OPAQUE_ORIGIN = "null"

function isDevelopment(): boolean {
  return process.env.NODE_ENV === "development"
}

function rejectOrigin(reason: string, entry: string): null {
  logger.warn(reason, { origin: entry })
  return null
}

export function parseConfiguredOrigin(entry: string): string | null {
  const trimmed = entry.trim()
  if (trimmed === "*" || trimmed.toLowerCase() === OPAQUE_ORIGIN) {
    return rejectOrigin("rejecting unsafe configured origin", trimmed)
  }
  if (!URL.canParse(trimmed)) {
    return rejectOrigin("rejecting invalid configured origin (not a valid URL)", trimmed)
  }
  const url = new URL(trimmed)
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return rejectOrigin("rejecting non-HTTP configured origin", trimmed)
  }
  if (url.protocol === "http:" && !isDevelopment()) {
    return rejectOrigin("rejecting non-HTTPS configured origin outside development", trimmed)
  }
  if (url.origin === OPAQUE_ORIGIN) {
    return rejectOrigin("rejecting configured origin with an opaque origin", trimmed)
  }
  return url.origin
}

export function configuredAdditionalOrigins(): string[] {
  const raw = process.env.ADDITIONAL_CORS_ORIGINS ?? ""
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map(parseConfiguredOrigin)
    .filter((origin): origin is string => origin !== null)
}
