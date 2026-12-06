import { UserKeyDocuments } from "@vindcom/platform-core/enrollment/user-key-documents"
import { UserKeyProtocol } from "@vindcom/platform-core/enrollment/user-key-protocol"
import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"
import type z from "zod"

export namespace UserKeyVerify {
  type Anchor = ConfigSignature.TrustAnchor

  type AnchoredInput = {
    readonly header: string | null | undefined
    readonly rawBody: string
    readonly typ: ConfigSignature.Typ
    readonly version: string
    readonly anchor: Anchor
    readonly nonce?: string
    readonly audience: string
    readonly userId?: string
    readonly nowSeconds: number
  }

  async function verifyAnchored(input: AnchoredInput): Promise<ConfigSignature.Envelope | null> {
    const deployment = input.anchor.tenantId
    if (!deployment) return null
    const result = await ConfigSignature.verify({
      header: input.header,
      rawBody: input.rawBody,
      typ: input.typ,
      anchor: input.anchor,
      expectedNonce: input.nonce,
      expectedAudience: input.audience,
      expectedUserId: input.userId,
      nowSeconds: input.nowSeconds,
    })
    if (!result.ok) return null
    const pinned = input.anchor.keys.some((key) => key.kid === result.envelope.kid)
    const bound = result.envelope.tenantId === deployment && result.envelope.version === input.version
    return pinned && bound ? result.envelope : null
  }

  function parseBody<T extends z.ZodType>(schema: T, rawBody: string): z.infer<T> | null {
    try {
      const parsed = schema.safeParse(JSON.parse(rawBody))
      return parsed.success ? parsed.data : null
    } catch {
      return null
    }
  }

  export type RegisterResponseInput = {
    readonly header: string | null | undefined
    readonly rawBody: string
    readonly anchor: Anchor
    readonly nonce: string
    readonly userKeyThumbprint: string
    readonly enrollmentId: string
    readonly nowSeconds: number
  }

  export async function verifyRegisterResponse(
    input: RegisterResponseInput,
  ): Promise<UserKeyProtocol.RegisterResponse | null> {
    const body = parseBody(UserKeyProtocol.RegisterResponse, input.rawBody)
    if (!body || body.enrollmentId !== input.enrollmentId) return null
    const envelope = await verifyAnchored({
      ...input,
      typ: "user_key",
      version: UserKeyProtocol.RESPONSE_VERSION_LABEL_USER_KEY,
      audience: input.userKeyThumbprint,
      userId: body.userKeyId,
    })
    return envelope ? body : null
  }

  export type RevocationInput = {
    readonly header: string | null | undefined
    readonly rawBody: string
    readonly anchor: Anchor
    readonly proofNonce: string
    readonly userKeyThumbprint: string
    readonly userKeyId: string
    readonly enrollmentId: string
    readonly nowSeconds: number
  }

  export async function verifyRevocationNoticeV2(
    input: RevocationInput,
  ): Promise<UserKeyDocuments.RevocationNoticeV2 | null> {
    const body = parseBody(UserKeyDocuments.RevocationNoticeV2, input.rawBody)
    if (!body || body.userKeyId !== input.userKeyId || body.enrollment.enrollmentId !== input.enrollmentId) return null
    const envelope = await verifyAnchored({
      ...input,
      typ: "revocation",
      version: UserKeyProtocol.REVOCATION_VERSION_LABEL_V2,
      nonce: input.proofNonce,
      audience: input.userKeyThumbprint,
      userId: input.userKeyId,
    })
    return envelope ? body : null
  }

  export type MachineAttestationInput = {
    readonly header: string | null | undefined
    readonly rawBody: string
    readonly anchor: Anchor
    readonly proofNonce: string
    readonly deviceKeyThumbprint: string
    readonly enrollmentId: string
    readonly makThumbprint: string
    readonly nowSeconds: number
  }

  export async function verifyMachineAttestationResponse(
    input: MachineAttestationInput,
  ): Promise<UserKeyProtocol.MachineAttestationResponse | null> {
    const body = parseBody(UserKeyProtocol.MachineAttestationResponse, input.rawBody)
    if (!body || body.enrollmentId !== input.enrollmentId || body.makThumbprint !== input.makThumbprint) return null
    const envelope = await verifyAnchored({
      ...input,
      typ: "enrollment",
      version: UserKeyProtocol.RESPONSE_VERSION_LABEL_MACHINE_ATTESTATION,
      nonce: input.proofNonce,
      audience: input.deviceKeyThumbprint,
      userId: input.enrollmentId,
    })
    return envelope ? body : null
  }

  export type DeviceCertInput = {
    readonly value: string
    readonly anchor: Anchor
    readonly subject: string
    readonly nowSeconds: number
  }

  export async function verifyDeviceCert(input: DeviceCertInput): Promise<UserKeyDocuments.DeviceCert | null> {
    const parts = UserKeyDocuments.parseDeviceCertHeader(input.value)
    if (!parts) return null
    const body = parseBody(UserKeyDocuments.DeviceCert, parts.rawBody)
    if (!body) return null
    const envelope = await verifyAnchored({
      header: parts.signature,
      rawBody: parts.rawBody,
      typ: "device_cert",
      version: UserKeyProtocol.DEVICE_CERT_VERSION_LABEL,
      anchor: input.anchor,
      audience: UserKeyProtocol.DEVICE_CERT_AUDIENCE,
      userId: input.subject,
      nowSeconds: input.nowSeconds,
    })
    if (!envelope || envelope.next || envelope.chain || envelope.recovery) return null
    if ((await UserKeyProtocol.userKeyThumbprint(body.userKeyPub)) !== body.userKeyThumbprint) return null
    const notAfterMs = Date.parse(body.notAfter)
    const fresh = input.nowSeconds * 1000 < notAfterMs && notAfterMs <= envelope.exp * 1000
    return fresh ? body : null
  }

  export type EnrollResponseV2Input = {
    readonly header: string | null | undefined
    readonly rawBody: string
    readonly consoleUrl: string
    readonly nonce: string
    readonly deviceKeyThumbprint: string
    readonly enrollmentKey: Uint8Array
    readonly makThumbprint: string | null
    readonly nowSeconds: number
  }

  export async function verifyEnrollResponseV2(
    input: EnrollResponseV2Input,
  ): Promise<UserKeyProtocol.EnrollResponseV2 | null> {
    const body = parseBody(UserKeyProtocol.EnrollResponseV2, input.rawBody)
    if (!body || body.consoleUrl !== input.consoleUrl || body.makThumbprint !== input.makThumbprint) return null
    const result = await ConfigSignature.verify({
      header: input.header,
      rawBody: input.rawBody,
      typ: "enrollment",
      anchor: null,
      firstUseKey: body.signingKey,
      expectedNonce: input.nonce,
      expectedAudience: input.deviceKeyThumbprint,
      expectedUserId: body.enrollmentId,
      nowSeconds: input.nowSeconds,
    })
    if (!result.ok || result.envelope.tenantId !== body.deploymentId) return null
    if (result.envelope.version !== UserKeyProtocol.RESPONSE_VERSION_LABEL_ENROLL_V2) return null
    const proofOk = await UserKeyProtocol.verifyServerProofV2(
      input.enrollmentKey,
      {
        enrollmentId: body.enrollmentId,
        deploymentId: body.deploymentId,
        kid: body.signingKey.kid,
        nonce: input.nonce,
        consoleUrl: input.consoleUrl,
        makThumbprint: input.makThumbprint,
      },
      body.serverProof,
    )
    return proofOk ? body : null
  }
}
