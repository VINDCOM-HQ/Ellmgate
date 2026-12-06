import { nowMs } from "@vindcom/admin-console-core/clock"
import { generateOpaqueToken, storeAuthCode, type AuthCodeData } from "../oidc-authz"
import { LocalAuth } from "../local-auth"
import type { LocalIdentity } from "../local-admin"

export namespace ChallengeCode {
  export type Binding = {
    readonly clientId: string
    readonly scope: string
    readonly codeChallenge: string
  }

  export async function issue(identity: LocalIdentity, binding: Binding, credentialVersion: number): Promise<string> {
    const code = generateOpaqueToken()
    const data: AuthCodeData = {
      sub: identity.userUuid,
      tid: identity.tenantId,
      groups: identity.isOwner ? [LocalAuth.LOCAL_ADMIN_GROUP] : [],
      email: identity.email,
      clientId: binding.clientId,
      codeChallenge: binding.codeChallenge,
      scope: binding.scope,
      authTime: Math.floor(nowMs() / 1000),
      credentialVersion,
      family: generateOpaqueToken(),
    }
    await storeAuthCode(code, data)
    return code
  }
}
