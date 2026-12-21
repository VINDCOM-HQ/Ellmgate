import { nowMs } from "@vindcom/admin-console-core/clock"
import { generateOpaqueToken, storeAuthCode, type AuthCodeData } from "../oidc-authz"
import type { LocalIdentity } from "../local-admin"
import { ReservedGroups } from "@vindcom/platform-core/security/reserved-groups"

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
      groups: ReservedGroups.forSubject({ isOwner: identity.isOwner, externalGroups: [] }),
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
