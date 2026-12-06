const JWT_PATTERN = /^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/

function looksLikeJwt(value: string): boolean {
  return JWT_PATTERN.test(value.trim())
}

function normalizeAuthorizationValue(value: string): string {
  const trimmed = value.trim()
  if (!trimmed) {
    return ""
  }
  if (trimmed.toLowerCase().startsWith("bearer ")) {
    return trimmed
  }
  if (looksLikeJwt(trimmed)) {
    return `Bearer ${trimmed}`
  }
  return trimmed
}

export function parseMcpHeadersText(text: string): Record<string, string> {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)

  if (lines.length === 1 && !lines[0].includes(":")) {
    const line = lines[0]
    return {
      Authorization: normalizeAuthorizationValue(line.toLowerCase().startsWith("bearer ") ? line : `Bearer ${line}`),
    }
  }

  const headers: Record<string, string> = {}
  for (const line of lines) {
    const colonIdx = line.indexOf(":")
    if (colonIdx > 0) {
      const key = line.slice(0, colonIdx).trim()
      const value = line.slice(colonIdx + 1).trim()
      if (!key || !value) {
        continue
      }
      headers[key] = key.toLowerCase() === "authorization" ? normalizeAuthorizationValue(value) : value
      continue
    }

    if (looksLikeJwt(line)) {
      headers.Authorization = `Bearer ${line}`
    }
  }

  return headers
}

export function normalizeMcpHeaders(headers: Record<string, string>): Record<string, string> {
  const normalized: Record<string, string> = {}
  for (const [key, value] of Object.entries(headers)) {
    const trimmed = value.trim()
    if (!trimmed) {
      continue
    }
    normalized[key] = key.toLowerCase() === "authorization" ? normalizeAuthorizationValue(trimmed) : trimmed
  }
  return normalized
}

export function hasAuthorizationHeader(headers: Record<string, string>): boolean {
  const authorization = headers.Authorization?.trim() ?? headers.authorization?.trim() ?? ""
  return authorization.length > "Bearer".length
}
