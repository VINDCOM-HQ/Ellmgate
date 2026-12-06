import { ConsoleUrl } from "@vindcom/platform-core/enrollment/console-url"
import { EnrollmentProtocol } from "@vindcom/platform-core/enrollment/protocol"
import { UserKeyHeaders } from "@vindcom/platform-core/enrollment/user-key-headers"
import { UserKeyProtocol } from "@vindcom/platform-core/enrollment/user-key-protocol"
import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"

const PKCS8_ED25519_PREFIX = Uint8Array.from([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20,
])
const URL_PARTS = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/([^/?#]*)([^?#]*)/
const DEVICE_REFUSALS: ReadonlySet<string> = new Set([
  "device_assertion_invalid",
  "device_revoked",
  "enrolled_device_required",
  "device_check_unavailable",
])

export namespace DeviceClient {
  export const DEVICE_PROOF_HEADER = "x-ellmgate-device-proof"

  export type Key = {
    readonly privateKey: CryptoKey
    readonly publicKey: string
    readonly thumbprint: string
  }

  export type AssertionFields = {
    readonly htm: string
    readonly htu: string
    readonly ath: string
    readonly ts: number
    readonly nonce: string
  }

  export type AssertionInput = {
    readonly htm: string
    readonly htu: string
    readonly bearer: string
    readonly ts?: number
    readonly nonce?: string
  }

  export type RegistrationInput = {
    readonly consoleUrl: string
    readonly enrollmentId: string
    readonly bearer: string
    readonly osAccount: string
    readonly platform: "windows" | "macos" | "linux"
  }

  export type ProofInput = {
    readonly purpose: "config" | "bootstrap" | "heartbeat"
    readonly enrollmentId: string
    readonly userKeyId: string
    readonly bearer: string
  }

  async function fromPrivateKey(privateKey: CryptoKey, publicRaw: Uint8Array): Promise<Key> {
    const publicKey = ConfigSignature.base64UrlEncode(publicRaw)
    return { privateKey, publicKey, thumbprint: await UserKeyProtocol.userKeyThumbprint(publicKey) }
  }

  export async function keyFromSeed(seed: Uint8Array): Promise<Key> {
    if (seed.length !== 32) throw new Error("an Ed25519 seed is 32 bytes")
    const pkcs8 = new Uint8Array(PKCS8_ED25519_PREFIX.length + seed.length)
    pkcs8.set(PKCS8_ED25519_PREFIX)
    pkcs8.set(seed, PKCS8_ED25519_PREFIX.length)
    const privateKey = await crypto.subtle.importKey("pkcs8", pkcs8, { name: "Ed25519" }, true, ["sign"])
    const jwk = await crypto.subtle.exportKey("jwk", privateKey)
    const publicRaw = jwk.x ? ConfigSignature.base64UrlDecode(jwk.x) : null
    if (!publicRaw) throw new Error("could not derive the Ed25519 public key")
    return fromPrivateKey(privateKey, publicRaw)
  }

  export async function generateKey(): Promise<Key> {
    const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair
    const publicRaw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))
    return fromPrivateKey(pair.privateKey, publicRaw)
  }

  export function canonicalHtu(input: string): string {
    const match = URL_PARTS.exec(input)
    if (!match) throw new Error("htu must be an absolute URL")
    const url = new URL(`${match[1]}://${match[2]}/`)
    return `${url.protocol}//${url.host}${match[3] ?? ""}`
  }

  export function assertionMessage(fields: AssertionFields): string {
    return EnrollmentProtocol.joinFields([
      UserKeyProtocol.DEVICE_ASSERTION_DOMAIN,
      fields.htm,
      canonicalHtu(fields.htu),
      fields.ath,
      String(fields.ts),
      fields.nonce,
    ])
  }

  export async function assertion(key: Key, input: AssertionInput): Promise<string> {
    const ts = input.ts ?? Math.floor(Date.now() / 1000)
    const nonce = input.nonce ?? EnrollmentProtocol.newNonce()
    const ath = await UserKeyProtocol.ath(input.bearer)
    const signature = await EnrollmentProtocol.signEd25519(
      key.privateKey,
      assertionMessage({ htm: input.htm, htu: input.htu, ath, ts, nonce }),
    )
    return `${ts}.${nonce}.${signature}`
  }

  function jsonSegment(value: unknown): string {
    return ConfigSignature.base64UrlEncode(new TextEncoder().encode(JSON.stringify(value)))
  }

  export async function gatewayDeviceProof(key: Key, input: AssertionInput): Promise<string> {
    const header = { typ: "dpop+jwt", alg: "EdDSA", jwk: { kty: "OKP", crv: "Ed25519", x: key.publicKey } }
    const claims = {
      jti: input.nonce ?? EnrollmentProtocol.newNonce(),
      htm: input.htm.toUpperCase(),
      htu: canonicalHtu(input.htu),
      iat: input.ts ?? Math.floor(Date.now() / 1000),
      ath: await UserKeyProtocol.ath(input.bearer),
    }
    const signingInput = `${jsonSegment(header)}.${jsonSegment(claims)}`
    return `${signingInput}.${await EnrollmentProtocol.signEd25519(key.privateKey, signingInput)}`
  }

  export async function registrationRequest(
    key: Key,
    input: RegistrationInput,
  ): Promise<UserKeyProtocol.RegisterRequest> {
    const canonical = ConsoleUrl.canonicalise(input.consoleUrl)
    if (!canonical.ok) throw new Error(`console URL is not canonical: ${canonical.error}`)
    const unsigned = {
      consoleUrl: canonical.url,
      enrollmentId: input.enrollmentId,
      userKeyPub: key.publicKey,
      osAccount: input.osAccount,
      ts: Math.floor(Date.now() / 1000),
      nonce: EnrollmentProtocol.newNonce(),
    }
    const proof = await UserKeyProtocol.signRegisterProof(
      key.privateKey,
      unsigned,
      await UserKeyProtocol.ath(input.bearer),
    )
    return UserKeyProtocol.RegisterRequest.parse({
      v: EnrollmentProtocol.VERSION,
      ...unsigned,
      proof,
      reported: { platform: input.platform, agentVersion: "conformance-harness" },
    })
  }

  export async function proofHeaders(key: Key, input: ProofInput): Promise<Record<string, string>> {
    const proof = await UserKeyHeaders.signUserKeyProof(
      key.privateKey,
      input.purpose,
      {
        enrollmentId: input.enrollmentId,
        userKeyId: input.userKeyId,
        ts: Math.floor(Date.now() / 1000),
        nonce: EnrollmentProtocol.newNonce(),
      },
      await UserKeyProtocol.ath(input.bearer),
    )
    return UserKeyHeaders.userKeyProofHeaders(proof, null)
  }

  export function certificateHeader(cert: { readonly body: string; readonly signature: string }): string {
    return `${cert.body}.${cert.signature}`
  }

  export function isDeviceRefusal(code: string | null): boolean {
    return code !== null && DEVICE_REFUSALS.has(code)
  }

  export function randomOsAccount(): string {
    return ConfigSignature.base64UrlEncode(crypto.getRandomValues(new Uint8Array(32)))
  }
}
