import { nowMs } from "@vindcom/admin-console-core/clock"
import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"
import { SignInSettings } from "@vindcom/platform-core/auth/sign-in-settings"
import { loadSigningMaterial } from "#lib/server/config-signing-keys.ts"
import { resolveConfiguredIntegrationTenantId } from "#lib/server/integration-access-key.ts"

export async function signSignInSettings(input: { readonly rawBody: string; readonly nonce: string }): Promise<string> {
  const tenantId = await resolveConfiguredIntegrationTenantId()
  const material = await loadSigningMaterial(tenantId)
  return ConfigSignature.sign({
    nowSeconds: Math.floor(nowMs() / 1000),
    privateKey: material.privateKey,
    kid: material.kid,
    typ: SignInSettings.SIGNATURE_TYPE,
    tenantId,
    userId: SignInSettings.SIGNATURE_PRINCIPAL,
    version: SignInSettings.SIGNATURE_VERSION,
    rawBody: input.rawBody,
    nonce: input.nonce,
    next: material.next,
    chain: material.chain,
    recovery: material.recovery,
  })
}
