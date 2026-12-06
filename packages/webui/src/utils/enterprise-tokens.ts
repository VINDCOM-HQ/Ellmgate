import type { TokenSet } from "@/utils/oidc"

export {
  clearEnrollmentConfig,
  loadEnrollmentConfig,
  storeEnrollmentConfig,
  type EnrollmentConfig,
} from "./enterprise-tokens-enrollment"

const EXPIRY_BUFFER_SECONDS = 5 * 60

let currentTokens: TokenSet | null = null

export function storeTokens(tokens: TokenSet): void {
  currentTokens = Object.freeze({ ...tokens })
}

export function loadTokens(): TokenSet | null {
  return currentTokens
}

export function clearTokens(): void {
  currentTokens = null
}

export function isExpired(tokens: TokenSet): boolean {
  const now = Math.floor(Date.now() / 1000)

  if (now + EXPIRY_BUFFER_SECONDS >= tokens.expiresAt) return true

  if (tokens.idToken) {
    const idExp = parseJwtExp(tokens.idToken)
    if (idExp === null) return true
    if (now + EXPIRY_BUFFER_SECONDS >= idExp) return true
  }

  return false
}

export function parseJwtExp(jwt: string): number | null {
  try {
    const parts = jwt.split(".")
    if (parts.length !== 3 || !parts[1]) return null
    const payload = JSON.parse(atob(parts[1].replace(/-/g, "+").replace(/_/g, "/"))) as {
      exp?: unknown
    }
    if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp)) return null
    return payload.exp
  } catch {
    return null
  }
}
