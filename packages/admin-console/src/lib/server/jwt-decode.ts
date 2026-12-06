export function decodeJwtPayload(token: string): Record<string, unknown> {
  const parts = token.split(".")
  if (parts.length !== 3) {
    throw new Error("Invalid JWT format")
  }
  const payload = parts[1]!
  const decoded = atob(payload.replace(/-/g, "+").replace(/_/g, "/"))
  return JSON.parse(decoded) as Record<string, unknown>
}

export function tokenTimes(token: string): { bearerAuthTime?: number; bearerIssuedAt?: number } {
  try {
    const claims = decodeJwtPayload(token)
    const whole = (value: unknown) =>
      typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined
    return { bearerAuthTime: whole(claims.auth_time), bearerIssuedAt: whole(claims.iat) }
  } catch {
    return {}
  }
}
