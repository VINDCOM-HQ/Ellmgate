import type { AuthContext } from "#lib/server/auth.ts"
import { decodeJwtPayload } from "#lib/server/jwt-decode.ts"

export function sessionHasMfa(auth: AuthContext): boolean {
  if (!auth.session?.idpToken) {
    return false
  }
  try {
    const claims = decodeJwtPayload(auth.session.idpToken)
    const amr = claims.amr
    if (Array.isArray(amr)) {
      return amr.some((value) => value === "mfa" || value === "otp" || value === "hwk")
    }
    const acr = typeof claims.acr === "string" ? claims.acr : ""
    return acr.includes("mfa") || acr.includes("phr") || acr.includes("multi-factor")
  } catch {
    return false
  }
}
