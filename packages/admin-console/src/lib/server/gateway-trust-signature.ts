import { nowMs } from "@vindcom/admin-console-core/clock"
import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"
import { loadSigningMaterial } from "./config-signing-keys"
import { resolveConfiguredIntegrationTenantId } from "./integration-access-key"

export const GATEWAY_TRUST_PRINCIPAL = "gateway"

export async function signGatewayTrustDocument(input: { rawBody: string; version: string }): Promise<string> {
  const tenantId = await resolveConfiguredIntegrationTenantId()
  const material = await loadSigningMaterial(tenantId)
  return ConfigSignature.sign({
    nowSeconds: Math.floor(nowMs() / 1000),
    privateKey: material.privateKey,
    kid: material.kid,
    typ: "gateway_trust",
    tenantId,
    userId: GATEWAY_TRUST_PRINCIPAL,
    version: input.version,
    rawBody: input.rawBody,
    next: material.next,
    chain: material.chain,
  })
}
