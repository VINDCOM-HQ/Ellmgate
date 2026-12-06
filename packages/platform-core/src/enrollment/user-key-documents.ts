import z from "zod"
import { EnrollmentProtocol } from "@vindcom/platform-core/enrollment/protocol"
import { UserKeyProtocol } from "@vindcom/platform-core/enrollment/user-key-protocol"
import { EnrollmentLifecycle } from "@vindcom/platform-core/schemas/enrollment-lifecycle"
import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"
import { CredentialVersion } from "@vindcom/platform-core/auth/credential-version"

export namespace UserKeyDocuments {
  const B64URL = /^[A-Za-z0-9_-]+$/

  export const Scope = z.enum(["machine", "user_key"])
  export type Scope = z.infer<typeof Scope>

  export const RevocationNoticeV2 = z
    .strictObject({
      v: z.literal(UserKeyProtocol.VERSION_2),
      code: z.literal(EnrollmentProtocol.ENROLLMENT_REVOKED),
      scope: Scope,
      enrollment: EnrollmentLifecycle.Status.refine(
        (status) => status.state === "revoked" && status.enrollmentId !== undefined,
        { message: "A version 2 revocation notice names the revoked machine enrolment" },
      ),
      userKeyId: UserKeyProtocol.UserKeyId,
      reregister: z.boolean(),
      revokedAt: EnrollmentLifecycle.Rfc3339,
    })
    .meta({ ref: "EnrollmentRevocationNoticeV2" })
  export type RevocationNoticeV2 = z.infer<typeof RevocationNoticeV2>

  export const EnrollmentRevocationEntry = z.strictObject({
    kind: z.literal("enrollment"),
    enrollmentId: EnrollmentLifecycle.Uuid,
    deviceKeyThumbprint: EnrollmentProtocol.Thumbprint,
    makThumbprint: EnrollmentProtocol.Thumbprint.nullable(),
    deviceIds: z.array(EnrollmentLifecycle.Uuid).max(64),
    revokedAt: EnrollmentLifecycle.Rfc3339,
  })

  export const UserKeyRevocationEntry = z.strictObject({
    kind: z.literal("user_key"),
    enrollmentId: EnrollmentLifecycle.Uuid,
    userKeyId: UserKeyProtocol.UserKeyId,
    userKeyThumbprint: EnrollmentProtocol.Thumbprint,
    revokedAt: EnrollmentLifecycle.Rfc3339,
  })

  export const BotHostRevocationEntry = z.strictObject({
    kind: z.literal("bot_host"),
    botHostId: EnrollmentLifecycle.Uuid,
    revokedAt: EnrollmentLifecycle.Rfc3339,
  })

  export const BotReplicaRevocationEntry = z.strictObject({
    kind: z.literal("bot_replica"),
    botHostId: EnrollmentLifecycle.Uuid,
    replicaId: EnrollmentLifecycle.Uuid,
    keyThumbprint: EnrollmentProtocol.Thumbprint,
    revokedAt: EnrollmentLifecycle.Rfc3339,
  })

  export const BotEpochEntry = z.strictObject({
    kind: z.literal("bot_epoch"),
    botHostId: EnrollmentLifecycle.Uuid,
    epoch: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    revokedAt: EnrollmentLifecycle.Rfc3339,
  })

  export const UserOffboardedEntry = z.strictObject({
    kind: z.literal("user_offboarded"),
    userId: EnrollmentLifecycle.Uuid,
    revokedAt: EnrollmentLifecycle.Rfc3339,
  })

  export const BOT_FEED_CAPABILITY = "bot-delegation-v1"
  export const BOT_ENTRY_KINDS = ["bot_epoch", "bot_host", "bot_replica", "user_offboarded"] as const
  export const CAPABILITY_GATED_KINDS: Readonly<Record<string, string>> = {
    ...Object.fromEntries(BOT_ENTRY_KINDS.map((kind) => [kind, BOT_FEED_CAPABILITY])),
  }

  export const RevocationEntryV2 = z.discriminatedUnion("kind", [
    EnrollmentRevocationEntry,
    UserKeyRevocationEntry,
    BotHostRevocationEntry,
    BotReplicaRevocationEntry,
    BotEpochEntry,
    UserOffboardedEntry,
    CredentialVersion.FeedEntry,
  ])
  export type RevocationEntryV2 = z.infer<typeof RevocationEntryV2>

  export const FeedPosition = z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("start") }),
    z.strictObject({ kind: z.literal("cursor"), value: EnrollmentProtocol.FeedCursor }),
    z.strictObject({ kind: z.literal("since"), value: z.string().min(1).max(64) }),
  ])
  export type FeedPosition = z.infer<typeof FeedPosition>

  export const RevocationFeedV2 = z
    .strictObject({
      v: z.literal(UserKeyProtocol.VERSION_2),
      revocations: z.array(RevocationEntryV2).max(EnrollmentProtocol.MAX_FEED_PAGE),
      nextCursor: EnrollmentProtocol.FeedCursor.nullable(),
      pollIntervalSeconds: z.number().int().min(1).max(EnrollmentProtocol.MAX_REVOCATION_PROPAGATION_SECONDS),
      position: FeedPosition.optional(),
    })
    .meta({ ref: "EnrollmentRevocationFeedV2" })
  export type RevocationFeedV2 = z.infer<typeof RevocationFeedV2>

  export const CertBinding = z.enum(["machine_attested", "asserted", "user_enrollment", "bot_replica"])
  export type CertBinding = z.infer<typeof CertBinding>

  type CertShape = {
    readonly userKeyId: string
    readonly userKeyThumbprint: string
    readonly enrollmentId: string
    readonly deviceKeyThumbprint: string
    readonly binding: CertBinding
    readonly attestedAt: string | null
  }

  function certBindingConsistent(cert: CertShape): boolean {
    if (cert.binding === "machine_attested") return cert.attestedAt !== null
    if (cert.binding === "asserted") return cert.attestedAt === null
    return (
      cert.attestedAt === null &&
      cert.userKeyId === cert.enrollmentId &&
      cert.userKeyThumbprint === cert.deviceKeyThumbprint
    )
  }

  export const DeviceCert = z
    .strictObject({
      v: z.literal(EnrollmentProtocol.VERSION),
      userKeyId: UserKeyProtocol.UserKeyId,
      userKeyPub: UserKeyProtocol.Ed25519PublicKey,
      userKeyThumbprint: EnrollmentProtocol.Thumbprint,
      enrollmentId: EnrollmentLifecycle.Uuid,
      deviceKeyThumbprint: EnrollmentProtocol.Thumbprint,
      binding: CertBinding,
      attestedAt: EnrollmentLifecycle.Rfc3339.nullable(),
      notAfter: EnrollmentLifecycle.Rfc3339,
    })
    .refine(certBindingConsistent, {
      message: "The certificate binding does not match its attestation and key fields",
    })
    .meta({ ref: "EnrollmentDeviceCert" })
  export type DeviceCert = z.infer<typeof DeviceCert>

  export function deviceCertHeader(rawBody: string, signature: string): string {
    return `${ConfigSignature.base64UrlEncode(new TextEncoder().encode(rawBody))}.${signature}`
  }

  export function deviceCertValue(ref: UserKeyProtocol.DeviceCertRef): string {
    return `${ref.body}.${ref.signature}`
  }

  export type DeviceCertParts = { readonly rawBody: string; readonly signature: string }

  export function parseDeviceCertHeader(value: string): DeviceCertParts | null {
    const parts = value.split(".")
    if (parts.length !== 3 || parts.some((part) => !B64URL.test(part))) return null
    const [body, encoded, signature] = parts as [string, string, string]
    if (body.length > UserKeyProtocol.MAX_DEVICE_CERT_BODY_LENGTH) return null
    const bytes = ConfigSignature.base64UrlDecode(body)
    if (!bytes || ConfigSignature.base64UrlEncode(bytes) !== body) return null
    try {
      const rawBody = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
      return { rawBody, signature: `${encoded}.${signature}` }
    } catch {
      return null
    }
  }
}
