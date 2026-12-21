import { env } from "#runtime-env"
import { ApiError } from "./api-utils"
import type { AuthContext } from "./auth"
import { IdentityProviderStore } from "./identity-provider-store"
import { decodeJwtPayload, tokenTimes } from "./jwt-decode"
import { LocalTokens } from "./local-issuer-tokens"
import { resolveIdpSubjectForPrincipal } from "./principal-subject"
import { consoleExchangeClientIds } from "./token-exchange-clients"
import { ReservedGroups } from "@vindcom/platform-core/security/reserved-groups"

export namespace ExchangedBearer {
  function refused(): ApiError {
    return new ApiError(401, "Authentication failed")
  }

  export function isConsoleToken(token: string): boolean {
    try {
      return decodeJwtPayload(token).iss === env().ADMIN_CONSOLE_URL
    } catch {
      return false
    }
  }

  export async function authenticate(token: string): Promise<AuthContext> {
    const claims = await LocalTokens.verifyAccessToken(token, env().ADMIN_CONSOLE_URL).catch(() => null)
    if (!claims) throw refused()
    const cfg = IdentityProviderStore.current()
    if (!consoleExchangeClientIds(cfg).includes(claims.clientId)) throw refused()
    const userId = await resolveIdpSubjectForPrincipal(claims.tid, claims.sub)
    if (!userId) throw refused()
    return {
      tenantId: claims.tid,
      userId,
      subjectSpace: "idp",
      email: claims.email ?? "",
      roles: ReservedGroups.withoutReserved(claims.groups),
      clientId: claims.clientId,
      session: null,
      ...tokenTimes(token),
      credentialVersion: claims.cv,
    }
  }
}
