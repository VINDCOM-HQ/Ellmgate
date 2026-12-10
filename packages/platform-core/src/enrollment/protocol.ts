import z from "zod"
import { ConsoleUrl } from "@vindcom/platform-core/enrollment/console-url"
import { EnrollmentLifecycle } from "@vindcom/platform-core/schemas/enrollment-lifecycle"
import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"

export namespace EnrollmentProtocol {
  export const VERSION = 1
  export const TOKEN_PREFIX = "egt_"
  export const HKDF_INFO = "ellmgate-enrol-v1"
  export const DEVICE_PROOF_DOMAIN = "ellmgate-device-proof-v1"
  export const CLIENT_PROOF_LABEL = "c"
  export const SERVER_PROOF_LABEL = "s"
  export const RESPONSE_VERSION_LABEL = "enrollment-v1"
  export const REVOCATION_VERSION_LABEL = "revocation-v1"
  export const SECRET_BYTES = 32
  export const KEY_BYTES = 32
  export const NONCE_BYTES = 16
  export const NONCE_TTL_SECONDS = 600
  export const RESPONSE_TTL_SECONDS = ConfigSignature.BOUND_TTL_SECONDS
  export const DEVICE_PROOF_WINDOW_SECONDS = 300
  export const LINK_TOKEN_TTL_SECONDS = 600
  export const BULK_TOKEN_MAX_TTL_SECONDS = 90 * 24 * 60 * 60
  export const USAGE_ALERT_PERCENT = 80
  export const REVOCATION_POLL_INTERVAL_SECONDS = 30
  export const MAX_REVOCATION_PROPAGATION_SECONDS = 60
  export const MAX_FEED_PAGE = 1000
  export const MAX_CHAIN_LINKS = ConfigSignature.MAX_CHAIN_LINKS
  export const LINK_SCHEME = "ellmgate://enroll"
  export const LINK_CONSOLE_PARAM = "console"
  export const LINK_TOKEN_PARAM = "token"
  export const MAX_HOSTNAME_LENGTH = 253
  export const MAX_LABEL_LENGTH = 63

  export const ENROLLMENT_FAILED = "enrollment_failed"
  export const DEVICE_PROOF_FAILED = "device_proof_failed"
  export const ENROLLMENT_REVOKED = "enrollment_revoked"

  export const HEADERS = {
    enrollmentId: "x-ellmgate-enrollment-id",
    timestamp: "x-ellmgate-device-timestamp",
    nonce: "x-ellmgate-device-nonce",
    signature: "x-ellmgate-device-signature",
  } as const

  const B64URL = /^[A-Za-z0-9_-]+$/
  const LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/
  const AGENT_VERSION = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$/
  const TIMESTAMP = /^(?:0|[1-9][0-9]{0,15})$/

  export function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
    const copy = new Uint8Array(bytes.byteLength)
    copy.set(bytes)
    return copy.buffer
  }

  export function utf8(text: string): ArrayBuffer {
    return toArrayBuffer(new TextEncoder().encode(text))
  }

  export function decodeFixed(value: string, length: number): Uint8Array | null {
    if (!B64URL.test(value)) return null
    const bytes = ConfigSignature.base64UrlDecode(value)
    if (!bytes || bytes.length !== length) return null
    return ConfigSignature.base64UrlEncode(bytes) === value ? bytes : null
  }

  function fixedBase64Url(length: number, message: string) {
    return z.string().refine((value) => decodeFixed(value, length) !== null, { message })
  }

  export function isRfc1123Hostname(value: string): boolean {
    if (value.length === 0 || value.length > MAX_HOSTNAME_LENGTH) return false
    return value.split(".").every((label) => label.length <= MAX_LABEL_LENGTH && LABEL.test(label))
  }

  export const TokenId = EnrollmentLifecycle.Uuid
  export const Secret = fixedBase64Url(SECRET_BYTES, "Expected a 256-bit base64url secret")
  export const Nonce = fixedBase64Url(NONCE_BYTES, "Expected a 128-bit base64url nonce")
  export const PublicKey = fixedBase64Url(32, "Expected a 32-byte Ed25519 public key")
  export const Mac = fixedBase64Url(32, "Expected an HMAC-SHA256 value")
  export const Signature = fixedBase64Url(64, "Expected an Ed25519 signature")
  export const Thumbprint = fixedBase64Url(32, "Expected an RFC 7638 SHA-256 thumbprint")
  export const Hostname = z.string().refine(isRfc1123Hostname, { message: "Expected an RFC 1123 hostname" })
  export const Platform = z.enum(["windows", "macos", "linux"])
  export type Platform = z.infer<typeof Platform>
  export const Arch = z.enum(["x64", "arm64"])
  export type Arch = z.infer<typeof Arch>
  export const AgentVersion = z.string().regex(AGENT_VERSION)

  export const Reported = z.strictObject({
    hostname: Hostname,
    platform: Platform,
    arch: Arch.optional(),
    agentVersion: AgentVersion.optional(),
  })
  export type Reported = z.infer<typeof Reported>

  export const EnrollRequest = z
    .strictObject({
      v: z.literal(VERSION),
      tokenId: TokenId,
      consoleUrl: z.string().min(1).max(ConsoleUrl.MAX_LENGTH),
      nonce: Nonce,
      deviceKeyPub: PublicKey,
      clientProof: Mac,
      reported: Reported.optional(),
    })
    .meta({ ref: "EnrollmentEnrollRequest" })
  export type EnrollRequest = z.infer<typeof EnrollRequest>

  export const Link = z.strictObject({ ...ConfigSignature.Link.shape })
  export type Link = z.infer<typeof Link>

  export const EnrollResponse = z
    .strictObject({
      v: z.literal(VERSION),
      enrollmentId: EnrollmentLifecycle.Uuid,
      deploymentId: EnrollmentLifecycle.Uuid,
      consoleUrl: ConsoleUrl.Canonical,
      signingKey: EnrollmentLifecycle.SigningKey,
      next: Link.optional(),
      chain: z.array(Link).max(MAX_CHAIN_LINKS),
      issuedAt: EnrollmentLifecycle.Rfc3339,
      serverProof: Mac,
    })
    .meta({ ref: "EnrollmentEnrollResponse" })
  export type EnrollResponse = z.infer<typeof EnrollResponse>

  export const DeviceProofPurpose = z.enum([
    "heartbeat",
    "unenroll",
    "bootstrap",
    "config",
    "audit",
    "logs",
    "packs",
    "attest",
    "relinquish",
    "register",
    "agent_heartbeat",
    "agent_policy",
    "agent_inventory",
  ])
  export type DeviceProofPurpose = z.infer<typeof DeviceProofPurpose>

  export const DeviceProof = z.strictObject({
    enrollmentId: EnrollmentLifecycle.Uuid,
    ts: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    nonce: Nonce,
    signature: Signature,
  })
  export type DeviceProof = z.infer<typeof DeviceProof>
  export type UnsignedDeviceProof = Omit<DeviceProof, "signature">

  export const UnenrollResult = z
    .strictObject({
      state: z.enum(["unenrolled", "revoked"]),
      enrollmentId: EnrollmentLifecycle.Uuid,
    })
    .meta({ ref: "EnrollmentUnenrollResult" })
  export type UnenrollResult = z.infer<typeof UnenrollResult>
  export const UnenrollResponse = z.strictObject({ data: UnenrollResult }).meta({ ref: "EnrollmentUnenrollResponse" })
  export type UnenrollResponse = z.infer<typeof UnenrollResponse>

  export const RevocationNotice = z
    .strictObject({
      v: z.literal(VERSION),
      code: z.literal(ENROLLMENT_REVOKED),
      enrollment: EnrollmentLifecycle.Status.refine((status) => status.state === "revoked", {
        message: "A revocation notice must carry state revoked",
      }),
      revokedAt: EnrollmentLifecycle.Rfc3339,
    })
    .meta({ ref: "EnrollmentRevocationNotice" })
  export type RevocationNotice = z.infer<typeof RevocationNotice>

  export const RevocationEntry = z.strictObject({
    enrollmentId: EnrollmentLifecycle.Uuid,
    deviceKeyThumbprint: Thumbprint,
    deviceIds: z.array(z.string().uuid()).max(64),
    revokedAt: EnrollmentLifecycle.Rfc3339,
  })
  export type RevocationEntry = z.infer<typeof RevocationEntry>

  export const FeedCursor = z.string().regex(B64URL).max(256)

  export type ParsedToken = { readonly tokenId: string; readonly secret: string }

  export function parseToken(raw: string): ParsedToken | null {
    if (!raw.startsWith(TOKEN_PREFIX)) return null
    const parts = raw.slice(TOKEN_PREFIX.length).split(".")
    if (parts.length !== 2) return null
    const [tokenId, secret] = parts as [string, string]
    if (!TokenId.safeParse(tokenId).success || !Secret.safeParse(secret).success) return null
    return { tokenId, secret }
  }

  export function formatToken(tokenId: string, secret: string): string {
    const token = `${TOKEN_PREFIX}${tokenId}.${secret}`
    if (!parseToken(token)) throw new Error("Enrolment token parts are malformed")
    return token
  }

  export function generateSecret(): string {
    return ConfigSignature.base64UrlEncode(crypto.getRandomValues(new Uint8Array(SECRET_BYTES)))
  }

  export function enrollmentLink(consoleUrl: string, token: string): string {
    return `${LINK_SCHEME}?${LINK_CONSOLE_PARAM}=${encodeURIComponent(consoleUrl)}#${LINK_TOKEN_PARAM}=${token}`
  }

  export async function deriveEnrollmentKey(secret: string): Promise<Uint8Array> {
    const ikm = decodeFixed(secret, SECRET_BYTES)
    if (!ikm) throw new Error("Enrolment secret is malformed")
    const material = await crypto.subtle.importKey("raw", toArrayBuffer(ikm), "HKDF", false, ["deriveBits"])
    const bits = await crypto.subtle.deriveBits(
      { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: utf8(HKDF_INFO) },
      material,
      KEY_BYTES * 8,
    )
    return new Uint8Array(bits)
  }

  export function joinFields(fields: readonly string[]): string {
    if (fields.some((field) => field.includes("\n"))) throw new Error("Proof fields must not contain a line feed")
    return fields.join("\n")
  }

  export type ClientProofInput = {
    readonly consoleUrl: string
    readonly nonce: string
    readonly deviceKeyPub: string
  }

  export type ServerProofInput = {
    readonly enrollmentId: string
    readonly deploymentId: string
    readonly kid: string
    readonly nonce: string
    readonly consoleUrl: string
  }

  export function clientProofMessage(input: ClientProofInput): string {
    return joinFields([CLIENT_PROOF_LABEL, input.consoleUrl, input.nonce, input.deviceKeyPub])
  }

  export function serverProofMessage(input: ServerProofInput): string {
    return joinFields([
      SERVER_PROOF_LABEL,
      input.enrollmentId,
      input.deploymentId,
      input.kid,
      input.nonce,
      input.consoleUrl,
    ])
  }

  async function hmacKey(key: Uint8Array, usage: "sign" | "verify") {
    if (key.length !== KEY_BYTES) throw new Error("Enrolment key is malformed")
    return crypto.subtle.importKey("raw", toArrayBuffer(key), { name: "HMAC", hash: "SHA-256" }, false, [usage])
  }

  export async function mac(key: Uint8Array, message: string): Promise<string> {
    const signature = await crypto.subtle.sign("HMAC", await hmacKey(key, "sign"), utf8(message))
    return ConfigSignature.base64UrlEncode(new Uint8Array(signature))
  }

  export async function verifyMac(key: Uint8Array, message: string, presented: string): Promise<boolean> {
    const bytes = decodeFixed(presented, 32)
    if (!bytes) return false
    return crypto.subtle.verify("HMAC", await hmacKey(key, "verify"), toArrayBuffer(bytes), utf8(message))
  }

  export function computeClientProof(key: Uint8Array, input: ClientProofInput): Promise<string> {
    return mac(key, clientProofMessage(input))
  }

  export function verifyClientProof(key: Uint8Array, input: ClientProofInput, proof: string): Promise<boolean> {
    return verifyMac(key, clientProofMessage(input), proof)
  }

  export function computeServerProof(key: Uint8Array, input: ServerProofInput): Promise<string> {
    return mac(key, serverProofMessage(input))
  }

  export function verifyServerProof(key: Uint8Array, input: ServerProofInput, proof: string): Promise<boolean> {
    return verifyMac(key, serverProofMessage(input), proof)
  }

  export async function deviceKeyThumbprint(deviceKeyPub: string): Promise<string> {
    if (!decodeFixed(deviceKeyPub, 32)) throw new Error("Device key is malformed")
    const canonical = `{"crv":"Ed25519","kty":"OKP","x":"${deviceKeyPub}"}`
    const digest = await crypto.subtle.digest("SHA-256", utf8(canonical))
    return ConfigSignature.base64UrlEncode(new Uint8Array(digest))
  }

  export function deviceProofMessage(purpose: DeviceProofPurpose, proof: UnsignedDeviceProof): string {
    return joinFields([DEVICE_PROOF_DOMAIN, purpose, proof.enrollmentId, String(proof.ts), proof.nonce])
  }

  export async function verifyEd25519(publicKey: string, signature: string, message: string): Promise<boolean> {
    const raw = decodeFixed(publicKey, 32)
    const bytes = decodeFixed(signature, 64)
    if (!raw || !bytes) return false
    try {
      const key = await crypto.subtle.importKey("raw", toArrayBuffer(raw), { name: "Ed25519" }, false, ["verify"])
      return await crypto.subtle.verify({ name: "Ed25519" }, key, toArrayBuffer(bytes), utf8(message))
    } catch {
      return false
    }
  }

  export async function signEd25519(privateKey: ConfigSignature.SigningKey, message: string): Promise<string> {
    const signature = await crypto.subtle.sign({ name: "Ed25519" }, privateKey, utf8(message))
    return ConfigSignature.base64UrlEncode(new Uint8Array(signature))
  }

  export function verifyDeviceProof(
    deviceKeyPub: string,
    purpose: DeviceProofPurpose,
    proof: DeviceProof,
  ): Promise<boolean> {
    return verifyEd25519(deviceKeyPub, proof.signature, deviceProofMessage(purpose, proof))
  }

  export async function signDeviceProof(
    privateKey: ConfigSignature.SigningKey,
    purpose: DeviceProofPurpose,
    proof: UnsignedDeviceProof,
  ): Promise<DeviceProof> {
    return { ...proof, signature: await signEd25519(privateKey, deviceProofMessage(purpose, proof)) }
  }

  export function newNonce(): string {
    return ConfigSignature.base64UrlEncode(crypto.getRandomValues(new Uint8Array(NONCE_BYTES)))
  }

  export function deviceProofHeaders(proof: DeviceProof): Record<string, string> {
    return {
      [HEADERS.enrollmentId]: proof.enrollmentId,
      [HEADERS.timestamp]: String(proof.ts),
      [HEADERS.nonce]: proof.nonce,
      [HEADERS.signature]: proof.signature,
    }
  }

  export type DeviceProofHeaders =
    | { readonly kind: "absent" }
    | { readonly kind: "malformed" }
    | { readonly kind: "present"; readonly proof: DeviceProof }

  export function readDeviceProofHeaders(headers: Headers): DeviceProofHeaders {
    const values = Object.values(HEADERS).map((name) => headers.get(name))
    if (values.every((value) => value === null)) return { kind: "absent" }
    const [enrollmentId, ts, nonce, signature] = values
    if (!enrollmentId || !ts || !nonce || !signature || !TIMESTAMP.test(ts)) return { kind: "malformed" }
    const parsed = DeviceProof.safeParse({ enrollmentId, ts: Number(ts), nonce, signature })
    return parsed.success ? { kind: "present", proof: parsed.data } : { kind: "malformed" }
  }

  export async function deploymentFingerprint(
    deploymentId: string,
    key: EnrollmentLifecycle.SigningKey,
  ): Promise<string> {
    const digest = new Uint8Array(
      await crypto.subtle.digest("SHA-256", utf8(joinFields([deploymentId, key.kid, key.publicKey]))),
    )
    return Array.from(digest.slice(0, 16), (byte) => byte.toString(16).padStart(2, "0")).join("")
  }
}
