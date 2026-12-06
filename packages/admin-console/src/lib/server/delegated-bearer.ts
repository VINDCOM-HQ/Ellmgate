import { DelegatedBearer } from "@vindcom/platform-core/auth/delegated-bearer"

const MAX_BEARER_LENGTH = 16_384

function unverifiedPayload(token: string): Record<string, unknown> | null {
  const part = token.split(".")[1]
  if (!part || token.length > MAX_BEARER_LENGTH) return null
  try {
    const value: unknown = JSON.parse(Buffer.from(part, "base64url").toString("utf8"))
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

export function claimsDelegation(token: string, consoleIssuer: () => string | null): boolean {
  const payload = unverifiedPayload(token)
  if (!payload || payload.azp !== DelegatedBearer.AZP) return false
  const issuer = consoleIssuer()
  return issuer !== null && payload.iss === issuer
}
