import { ShadowAiAgent } from "@vindcom/platform-core/schemas/shadow-ai-agent"
import { nowMs } from "@vindcom/admin-console-core/clock"
import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"
import { EnrollmentProtocol } from "@vindcom/platform-core/enrollment/protocol"
import { UserKeyProtocol } from "@vindcom/platform-core/enrollment/user-key-protocol"
import { loadSigningMaterial, type SigningMaterial } from "#lib/server/config-signing-keys.ts"

export type SigningKeyMaterial = Pick<SigningMaterial, "kid" | "privateKey" | "next" | "chain" | "recovery">

export type BoundSignInput = {
  readonly nonce: string
  readonly audience: string
  readonly rawBody: string
}

export type UserKeySigner = {
  readonly tenantId: string
  readonly signRegistration: (input: BoundSignInput & { readonly userKeyId: string }) => Promise<string>
  readonly signRevocationV2: (input: BoundSignInput & { readonly userKeyId: string }) => Promise<string>
  readonly signMachineAttestation: (input: BoundSignInput & { readonly enrollmentId: string }) => Promise<string>
  readonly signAgentPolicy: (input: BoundSignInput & { readonly enrollmentId: string }) => Promise<string>
  readonly signDeviceCert: (input: {
    readonly subject: string
    readonly rawBody: string
    readonly ttlSeconds: number
  }) => Promise<string>
  readonly nowSeconds: () => number
}

const systemSeconds = () => Math.floor(nowMs() / 1000)

export function userKeySigner(
  tenantId: string,
  material: SigningKeyMaterial,
  nowSeconds: () => number = systemSeconds,
): UserKeySigner {
  const bound = (typ: ConfigSignature.Typ, version: string, principal: string, input: BoundSignInput) =>
    ConfigSignature.sign({
      privateKey: material.privateKey,
      kid: material.kid,
      typ,
      tenantId,
      userId: principal,
      version,
      rawBody: input.rawBody,
      nonce: input.nonce,
      audience: input.audience,
      ttlSeconds: EnrollmentProtocol.RESPONSE_TTL_SECONDS,
      nowSeconds: nowSeconds(),
      next: material.next,
      chain: material.chain,
      recovery: material.recovery,
    })
  return {
    tenantId,
    nowSeconds,
    signRegistration: (input) =>
      bound("user_key", UserKeyProtocol.RESPONSE_VERSION_LABEL_USER_KEY, input.userKeyId, input),
    signRevocationV2: (input) =>
      bound("revocation", UserKeyProtocol.REVOCATION_VERSION_LABEL_V2, input.userKeyId, input),
    signMachineAttestation: (input) =>
      bound("enrollment", UserKeyProtocol.RESPONSE_VERSION_LABEL_MACHINE_ATTESTATION, input.enrollmentId, input),
    signAgentPolicy: (input) => bound("agent_policy", ShadowAiAgent.POLICY_VERSION_LABEL, input.enrollmentId, input),
    signDeviceCert: (input) =>
      ConfigSignature.sign({
        privateKey: material.privateKey,
        kid: material.kid,
        typ: "device_cert",
        tenantId,
        userId: input.subject,
        version: UserKeyProtocol.DEVICE_CERT_VERSION_LABEL,
        rawBody: input.rawBody,
        audience: UserKeyProtocol.DEVICE_CERT_AUDIENCE,
        ttlSeconds: input.ttlSeconds,
        nowSeconds: nowSeconds(),
      }),
  }
}

export async function loadUserKeySigner(tenantId: string): Promise<UserKeySigner> {
  return userKeySigner(tenantId, await loadSigningMaterial(tenantId))
}
