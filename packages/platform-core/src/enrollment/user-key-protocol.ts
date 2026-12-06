import z from "zod"
import { ConsoleUrl } from "@vindcom/platform-core/enrollment/console-url"
import { Ed25519Key } from "@vindcom/platform-core/enrollment/ed25519-key"
import { EnrollmentProtocol } from "@vindcom/platform-core/enrollment/protocol"
import { MachineAttestationKey } from "@vindcom/platform-core/enrollment/mak"
import { StrictJson } from "@vindcom/platform-core/enrollment/strict-json"
import { EnrollmentLifecycle } from "@vindcom/platform-core/schemas/enrollment-lifecycle"
import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"

export namespace UserKeyProtocol {
  export const VERSION_2 = 2
  export const USER_KEY_PROOF_DOMAIN = "ellmgate-user-key-proof-v1"
  export const USER_KEY_REGISTER_DOMAIN = "ellmgate-user-key-register-v1"
  export const MAK_POSSESSION_DOMAIN = "ellmgate-mak-possession-v1"
  export const MAK_COSIGN_DOMAIN = "ellmgate-mak-cosign-v1"
  export const MAK_HEARTBEAT_DOMAIN = "ellmgate-mak-heartbeat-v1"
  export const MAK_ATTEST_DOMAIN = "ellmgate-mak-attest-v1"
  export const MAK_ATTEST_AUTHORISE_DOMAIN = "ellmgate-mak-attest-authorise-v1"
  export const OS_ACCOUNT_DOMAIN = "ellmgate-os-account-v1"
  export const DEVICE_ASSERTION_DOMAIN = "ellmgate-device-assertion-v1"
  export const CLIENT_PROOF_LABEL_V2 = "c2"
  export const SERVER_PROOF_LABEL_V2 = "s2"
  export const RESPONSE_VERSION_LABEL_ENROLL_V2 = "enrollment-v2"
  export const RESPONSE_VERSION_LABEL_MACHINE_ATTESTATION = "machine-attestation-v1"
  export const RESPONSE_VERSION_LABEL_USER_KEY = "user-key-v1"
  export const REVOCATION_VERSION_LABEL_V2 = "revocation-v2"
  export const DEVICE_CERT_VERSION_LABEL = "device-cert-v1"
  export const DEVICE_CERT_AUDIENCE = "gateway"
  export const DEVICE_CERT_TTL_SECONDS = 3600
  export const USER_KEY_CAP_DEFAULT = 25
  export const USER_KEY_DORMANT_DAYS_DEFAULT = 90
  export const ATTESTATION_MAX_AGE_HOURS_DEFAULT = 24
  export const MAX_REGISTER_BYTES = 8 * 1024
  export const MAX_MACHINE_ATTESTATION_BYTES = 2 * 1024
  export const MAX_RELINQUISH_BYTES = 256
  export const MAX_DEVICE_CERT_BODY_LENGTH = 4096
  export const MAX_SIGNATURE_HEADER_LENGTH = 16_384

  export const USER_KEY_FAILED = "user_key_failed"
  export const USER_KEY_BLOCKED = "user_key_blocked"
  export const USER_KEY_CAP_REACHED = "user_key_cap_reached"
  export const USER_KEY_UNAVAILABLE = "user_key_unavailable"
  export const ENROLLED_DEVICE_REQUIRED = "enrolled_device_required"
  export const MAK_REQUIRED = "mak_required"
  export const DeviceProofReason = z.enum(["unknown_key", "bad_signature", "revoked", "retry"])
  export type DeviceProofReason = z.infer<typeof DeviceProofReason>

  const BEARER = /^[\x21-\x7e]+$/
  const B64URL = /^[A-Za-z0-9_-]+$/
  const SIGNATURE_HEADER = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/

  const fixed = (length: number, message: string) =>
    z.string().refine((value) => EnrollmentProtocol.decodeFixed(value, length) !== null, { message })

  export const UserKeyId = EnrollmentLifecycle.Uuid
  export const OsAccount = fixed(32, "Expected a 32-byte base64url OS account hash")
  export const Ath = fixed(32, "Expected a 32-byte base64url bearer hash")
  export const OsAccountSalt = fixed(32, "Expected a 32-byte base64url OS account salt")
  export const Ed25519PublicKey = z.string().refine(Ed25519Key.isAcceptable, {
    message: "Expected a canonical Ed25519 public key that is not of small order",
  })
  export const MakRequirement = z.enum(["optional", "required"])
  export type MakRequirement = z.infer<typeof MakRequirement>

  export function isBearerHash(value: string): boolean {
    return EnrollmentProtocol.decodeFixed(value, 32) !== null
  }

  function requireBearerHash(value: string): void {
    if (!isBearerHash(value)) throw new Error("A bearer hash (ath) is required")
  }
  export const Binding = z.enum(["machine_attested", "asserted"])
  export type Binding = z.infer<typeof Binding>
  export const Timestamp = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)

  export const MakOffer = z.strictObject({
    pub: MachineAttestationKey.PublicKey,
    protection: MachineAttestationKey.Protection,
    possession: MachineAttestationKey.Signature,
  })
  export type MakOffer = z.infer<typeof MakOffer>

  export const EnrollRequestV2 = z
    .strictObject({
      v: z.literal(VERSION_2),
      tokenId: EnrollmentProtocol.TokenId,
      consoleUrl: z.string().min(1).max(ConsoleUrl.MAX_LENGTH),
      nonce: EnrollmentProtocol.Nonce,
      deviceKeyPub: Ed25519PublicKey,
      mak: MakOffer.optional(),
      clientProof: EnrollmentProtocol.Mac,
      reported: EnrollmentProtocol.Reported.optional(),
    })
    .meta({ ref: "EnrollmentEnrollRequestV2" })
  export type EnrollRequestV2 = z.infer<typeof EnrollRequestV2>

  export const AnyEnrollRequest = z.discriminatedUnion("v", [EnrollmentProtocol.EnrollRequest, EnrollRequestV2])
  export type AnyEnrollRequest = z.infer<typeof AnyEnrollRequest>

  export const EnrollResponseV2 = z
    .strictObject({
      ...EnrollmentProtocol.EnrollResponse.shape,
      v: z.literal(VERSION_2),
      makThumbprint: EnrollmentProtocol.Thumbprint.nullable(),
    })
    .meta({ ref: "EnrollmentEnrollResponseV2" })
  export type EnrollResponseV2 = z.infer<typeof EnrollResponseV2>

  export const MachineAttestationRequest = z
    .strictObject({
      v: z.literal(EnrollmentProtocol.VERSION),
      mak: z.strictObject({ pub: MachineAttestationKey.PublicKey, protection: MachineAttestationKey.Protection }),
      possession: MachineAttestationKey.Signature,
      authorisation: EnrollmentProtocol.Signature,
      replace: z.boolean().optional(),
    })
    .meta({ ref: "EnrollmentMachineAttestationRequest" })
  export type MachineAttestationRequest = z.infer<typeof MachineAttestationRequest>

  export const MachineAttestationResponse = z
    .strictObject({
      v: z.literal(EnrollmentProtocol.VERSION),
      enrollmentId: EnrollmentLifecycle.Uuid,
      makThumbprint: EnrollmentProtocol.Thumbprint,
      registeredAt: EnrollmentLifecycle.Rfc3339,
    })
    .meta({ ref: "EnrollmentMachineAttestationResponse" })
  export type MachineAttestationResponse = z.infer<typeof MachineAttestationResponse>

  export const MachineUserKeysDocument = z
    .strictObject({
      v: z.literal(EnrollmentProtocol.VERSION),
      enrollmentId: EnrollmentLifecycle.Uuid,
      osAccountSalt: OsAccountSalt,
    })
    .meta({ ref: "EnrollmentMachineUserKeysDocument" })
  export type MachineUserKeysDocument = z.infer<typeof MachineUserKeysDocument>

  export const MAK_KEY_NAME = /^Ellmgate-MAK-[0-9a-f]{16}-[0-9a-f]{8}$/
  export const MakKeyProvider = z.enum(["platform", "software"])
  export type MakKeyProvider = z.infer<typeof MakKeyProvider>

  export const MachineAttestationDocument = z
    .strictObject({
      v: z.literal(EnrollmentProtocol.VERSION),
      enrollmentId: EnrollmentLifecycle.Uuid,
      keyName: z.string().regex(MAK_KEY_NAME),
      provider: MakKeyProvider,
      makThumbprint: EnrollmentProtocol.Thumbprint,
      createdAt: EnrollmentLifecycle.Rfc3339,
    })
    .meta({ ref: "EnrollmentMachineAttestationDocument" })
  export type MachineAttestationDocument = z.infer<typeof MachineAttestationDocument>

  export async function registrationNoticeKeyId(thumbprint: string): Promise<string> {
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", EnrollmentProtocol.utf8(thumbprint)))
    const bytes = digest.slice(0, 16)
    bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x80
    bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
  }

  export function satisfiesMakRequirement(request: AnyEnrollRequest, requirement: MakRequirement): boolean {
    if (requirement === "optional") return true
    return request.v === VERSION_2 && request.mak !== undefined
  }

  export const RegisterReported = z.strictObject({
    platform: EnrollmentProtocol.Platform,
    agentVersion: EnrollmentProtocol.AgentVersion.optional(),
  })

  export const RegisterRequest = z
    .strictObject({
      v: z.literal(EnrollmentProtocol.VERSION),
      consoleUrl: ConsoleUrl.Canonical,
      enrollmentId: EnrollmentLifecycle.Uuid,
      userKeyPub: Ed25519PublicKey,
      osAccount: OsAccount,
      ts: Timestamp,
      nonce: EnrollmentProtocol.Nonce,
      proof: EnrollmentProtocol.Signature,
      makCosign: MachineAttestationKey.Signature.optional(),
      reported: RegisterReported.optional(),
    })
    .meta({ ref: "EnrollmentUserKeyRegisterRequest" })
  export type RegisterRequest = z.infer<typeof RegisterRequest>
  export type RegisterInput = Pick<
    RegisterRequest,
    "consoleUrl" | "enrollmentId" | "userKeyPub" | "osAccount" | "ts" | "nonce"
  >

  export const DeviceCertRef = z.strictObject({
    body: z.string().regex(B64URL).max(MAX_DEVICE_CERT_BODY_LENGTH),
    signature: z.string().regex(SIGNATURE_HEADER).max(MAX_SIGNATURE_HEADER_LENGTH),
  })
  export type DeviceCertRef = z.infer<typeof DeviceCertRef>

  export const RegisterResponse = z
    .strictObject({
      v: z.literal(EnrollmentProtocol.VERSION),
      userKeyId: UserKeyId,
      enrollmentId: EnrollmentLifecycle.Uuid,
      binding: Binding,
      attestedAt: EnrollmentLifecycle.Rfc3339.nullable(),
      supersedes: UserKeyId.nullable(),
      deviceCert: DeviceCertRef,
      issuedAt: EnrollmentLifecycle.Rfc3339,
    })
    .refine((value) => (value.binding === "machine_attested") === (value.attestedAt !== null), {
      message: "attestedAt is set exactly when the binding is machine_attested",
    })
    .meta({ ref: "EnrollmentUserKeyRegisterResponse" })
  export type RegisterResponse = z.infer<typeof RegisterResponse>

  export const UserKeyProof = z.strictObject({
    enrollmentId: EnrollmentLifecycle.Uuid,
    userKeyId: UserKeyId,
    ts: Timestamp,
    nonce: EnrollmentProtocol.Nonce,
    signature: EnrollmentProtocol.Signature,
  })
  export type UserKeyProof = z.infer<typeof UserKeyProof>
  export type UnsignedUserKeyProof = Omit<UserKeyProof, "signature">

  export const RelinquishReason = z.enum(["idp_refused"])
  export const RelinquishRequest = z
    .strictObject({ reason: RelinquishReason.optional() })
    .meta({ ref: "EnrollmentUserKeyRelinquishRequest" })
  export type RelinquishRequest = z.infer<typeof RelinquishRequest>

  export const RelinquishResult = z
    .strictObject({ state: z.literal("revoked"), userKeyId: UserKeyId })
    .meta({ ref: "EnrollmentUserKeyRelinquishResult" })
  export type RelinquishResult = z.infer<typeof RelinquishResult>
  export const RelinquishResponse = z
    .strictObject({ data: RelinquishResult })
    .meta({ ref: "EnrollmentUserKeyRelinquishResponse" })
  export type RelinquishResponse = z.infer<typeof RelinquishResponse>

  export function parseRelinquishBody(raw: string): RelinquishRequest | null {
    if (raw === "") return {}
    const parsed = StrictJson.parse(raw, MAX_RELINQUISH_BYTES)
    if (!parsed.ok) return null
    const result = RelinquishRequest.safeParse(parsed.value)
    return result.success ? result.data : null
  }

  async function sha256B64Url(text: string): Promise<string> {
    const digest = await crypto.subtle.digest("SHA-256", EnrollmentProtocol.utf8(text))
    return ConfigSignature.base64UrlEncode(new Uint8Array(digest))
  }

  export async function ath(bearer: string): Promise<string> {
    if (!BEARER.test(bearer)) throw new Error("Bearer must be non-empty printable ASCII")
    return sha256B64Url(bearer)
  }

  export function osAccountInput(enrollmentId: string, osPrincipal: string): string {
    return EnrollmentProtocol.joinFields([OS_ACCOUNT_DOMAIN, enrollmentId, osPrincipal])
  }

  export async function osAccount(salt: string, enrollmentId: string, osPrincipal: string): Promise<string> {
    const key = EnrollmentProtocol.decodeFixed(salt, 32)
    if (!key) throw new Error("OS account salt is malformed")
    if (osPrincipal.length === 0) throw new Error("OS principal must not be empty")
    return EnrollmentProtocol.mac(key, osAccountInput(enrollmentId, osPrincipal))
  }

  export function userKeyThumbprint(userKeyPub: string): Promise<string> {
    return EnrollmentProtocol.deviceKeyThumbprint(userKeyPub)
  }

  export type ClientProofV2Input = EnrollmentProtocol.ClientProofInput & {
    readonly makThumbprint: string | null
    readonly makProtection: MachineAttestationKey.Protection | null
  }

  export type ServerProofV2Input = EnrollmentProtocol.ServerProofInput & { readonly makThumbprint: string | null }

  export function clientProofV2Message(input: ClientProofV2Input): string {
    return EnrollmentProtocol.joinFields([
      CLIENT_PROOF_LABEL_V2,
      input.consoleUrl,
      input.nonce,
      input.deviceKeyPub,
      input.makThumbprint ?? "",
      input.makProtection ?? "",
    ])
  }

  export function serverProofV2Message(input: ServerProofV2Input): string {
    return EnrollmentProtocol.joinFields([
      SERVER_PROOF_LABEL_V2,
      input.enrollmentId,
      input.deploymentId,
      input.kid,
      input.nonce,
      input.consoleUrl,
      input.makThumbprint ?? "",
    ])
  }

  export function computeClientProofV2(key: Uint8Array, input: ClientProofV2Input): Promise<string> {
    return EnrollmentProtocol.mac(key, clientProofV2Message(input))
  }

  export function verifyClientProofV2(key: Uint8Array, input: ClientProofV2Input, proof: string): Promise<boolean> {
    return EnrollmentProtocol.verifyMac(key, clientProofV2Message(input), proof)
  }

  export function computeServerProofV2(key: Uint8Array, input: ServerProofV2Input): Promise<string> {
    return EnrollmentProtocol.mac(key, serverProofV2Message(input))
  }

  export function verifyServerProofV2(key: Uint8Array, input: ServerProofV2Input, proof: string): Promise<boolean> {
    return EnrollmentProtocol.verifyMac(key, serverProofV2Message(input), proof)
  }

  export function makPossessionMessage(input: {
    readonly consoleUrl: string
    readonly nonce: string
    readonly deviceKeyPub: string
    readonly makThumbprint: string
  }): string {
    return EnrollmentProtocol.joinFields([
      MAK_POSSESSION_DOMAIN,
      input.consoleUrl,
      input.nonce,
      input.deviceKeyPub,
      input.makThumbprint,
    ])
  }

  export async function verifyMakPossession(request: EnrollRequestV2): Promise<boolean> {
    if (!request.mak) return false
    const makThumbprint = await MachineAttestationKey.thumbprint(request.mak.pub)
    const message = makPossessionMessage({ ...request, makThumbprint })
    return MachineAttestationKey.verify(request.mak.pub, request.mak.possession, message)
  }

  export type MakAttestInput = {
    readonly consoleUrl: string
    readonly enrollmentId: string
    readonly proofNonce: string
    readonly deviceKeyThumbprint: string
    readonly makThumbprint: string
  }

  export function makAttestMessage(input: MakAttestInput): string {
    return EnrollmentProtocol.joinFields([
      MAK_ATTEST_DOMAIN,
      input.consoleUrl,
      input.enrollmentId,
      input.proofNonce,
      input.deviceKeyThumbprint,
      input.makThumbprint,
    ])
  }

  export type MakAttestAuthorisationInput = {
    readonly consoleUrl: string
    readonly enrollmentId: string
    readonly proofNonce: string
    readonly makThumbprint: string
    readonly protection: MachineAttestationKey.Protection
    readonly replace: boolean
  }

  export function makAttestAuthorisationMessage(input: MakAttestAuthorisationInput): string {
    return EnrollmentProtocol.joinFields([
      MAK_ATTEST_AUTHORISE_DOMAIN,
      input.consoleUrl,
      input.enrollmentId,
      input.proofNonce,
      input.makThumbprint,
      input.protection,
      input.replace ? "1" : "0",
    ])
  }

  export function signMakAttestAuthorisation(
    deviceKey: ConfigSignature.SigningKey,
    input: MakAttestAuthorisationInput,
  ): Promise<string> {
    return EnrollmentProtocol.signEd25519(deviceKey, makAttestAuthorisationMessage(input))
  }

  export async function verifyMakAttestAuthorisation(
    deviceKeyPub: string,
    request: MachineAttestationRequest,
    context: { readonly consoleUrl: string; readonly enrollmentId: string; readonly proofNonce: string },
  ): Promise<boolean> {
    const message = makAttestAuthorisationMessage({
      consoleUrl: context.consoleUrl,
      enrollmentId: context.enrollmentId,
      proofNonce: context.proofNonce,
      makThumbprint: await MachineAttestationKey.thumbprint(request.mak.pub),
      protection: request.mak.protection,
      replace: request.replace === true,
    })
    return EnrollmentProtocol.verifyEd25519(deviceKeyPub, request.authorisation, message)
  }

  export async function verifyMakAttest(request: MachineAttestationRequest, input: MakAttestInput): Promise<boolean> {
    if ((await MachineAttestationKey.thumbprint(request.mak.pub)) !== input.makThumbprint) return false
    return MachineAttestationKey.verify(request.mak.pub, request.possession, makAttestMessage(input))
  }

  export function registerProofMessage(input: RegisterInput, bearerHash: string): string {
    return EnrollmentProtocol.joinFields([
      USER_KEY_REGISTER_DOMAIN,
      input.consoleUrl,
      input.enrollmentId,
      input.userKeyPub,
      input.osAccount,
      String(input.ts),
      input.nonce,
      bearerHash,
    ])
  }

  export async function signRegisterProof(
    privateKey: ConfigSignature.SigningKey,
    input: RegisterInput,
    bearerHash: string,
  ): Promise<string> {
    requireBearerHash(bearerHash)
    return EnrollmentProtocol.signEd25519(privateKey, registerProofMessage(input, bearerHash))
  }

  export function verifyRegisterProof(request: RegisterRequest, bearerHash: string): Promise<boolean> {
    if (!isBearerHash(bearerHash)) return Promise.resolve(false)
    return EnrollmentProtocol.verifyEd25519(
      request.userKeyPub,
      request.proof,
      registerProofMessage(request, bearerHash),
    )
  }

  export function makCosignMessage(input: RegisterInput, thumbprint: string, bearerHash: string): string {
    return EnrollmentProtocol.joinFields([
      MAK_COSIGN_DOMAIN,
      input.consoleUrl,
      input.enrollmentId,
      thumbprint,
      input.osAccount,
      String(input.ts),
      input.nonce,
      bearerHash,
    ])
  }

  export async function signMakCosign(
    privateKey: ConfigSignature.SigningKey,
    input: RegisterInput,
    bearerHash: string,
  ): Promise<string> {
    requireBearerHash(bearerHash)
    const thumbprint = await userKeyThumbprint(input.userKeyPub)
    return MachineAttestationKey.sign(privateKey, makCosignMessage(input, thumbprint, bearerHash))
  }

  export async function verifyMakCosign(
    mak: MachineAttestationKey.PublicKey,
    request: RegisterRequest,
    bearerHash: string,
  ): Promise<boolean> {
    if (!request.makCosign || !isBearerHash(bearerHash)) return false
    const thumbprint = await userKeyThumbprint(request.userKeyPub)
    return MachineAttestationKey.verify(mak, request.makCosign, makCosignMessage(request, thumbprint, bearerHash))
  }
}
