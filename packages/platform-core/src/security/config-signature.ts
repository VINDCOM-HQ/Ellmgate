import z from "zod"

export namespace ConfigSignature {
  export const SIGNATURE_HEADER = "x-ellmgate-config-signature"
  export const NONCE_HEADER = "x-ellmgate-config-nonce"
  export const ALGORITHM = "Ed25519"
  export const ENVELOPE_VERSION = 2
  export const DEFAULT_TTL_SECONDS = 300
  export const CLOCK_SKEW_SECONDS = 120
  export const MAX_LIFETIME_SECONDS = 3600
  export const BOUND_TTL_SECONDS = 300
  export const MAX_CHAIN_LINKS = 8
  export const MAX_TRUSTED_KEYS = 4
  export const LINK_DOMAIN = "ellmgate.config-key-link.v1"
  export const RECOVERY_LINK_DOMAIN = "ellmgate.recovery-endorsement.v1"
  export const RECOVERY_ROTATION_DOMAIN = "ellmgate.recovery-key-rotation.v1"
  export const KID_PREFIX = "k1_"

  export type SigningKey = Awaited<ReturnType<typeof crypto.subtle.importKey>>

  const B64URL = /^[A-Za-z0-9_-]+$/
  const NONCE_PATTERN = /^[A-Za-z0-9_-]{16,128}$/

  export const Kid = z.string().regex(/^k1_[A-Za-z0-9_-]{16}$/)
  export const PublicKeyB64 = z.string().regex(B64URL).length(43)

  export const PublicKey = z.object({ kid: Kid, publicKey: PublicKeyB64 })
  export type PublicKey = z.infer<typeof PublicKey>

  const SignatureB64 = z.string().regex(B64URL).length(86)

  export const Link = z.object({
    kid: Kid,
    publicKey: PublicKeyB64,
    endorsedBy: Kid,
    sig: SignatureB64,
  })
  export type Link = z.infer<typeof Link>

  export const RecoveryKey = z
    .strictObject({
      kid: Kid,
      publicKey: PublicKeyB64,
      endorsedBy: Kid.optional(),
      sig: SignatureB64.optional(),
    })
    .refine((value) => (value.endorsedBy === undefined) === (value.sig === undefined), {
      message: "endorsedBy and sig must be present together",
    })
  export type RecoveryKey = z.infer<typeof RecoveryKey>

  export type LinkDomain = "config" | "recovery" | "recovery-rotation"

  export const Typ = z.enum([
    "bootstrap",
    "config",
    "gateway_trust",
    "enrollment",
    "revocation",
    "user_key",
    "device_cert",
    "bot_policy",
    "bot_revocations",
    "sign_in_settings",
    "agent_policy",
  ])
  export type Typ = z.infer<typeof Typ>

  export const BOUND_TYPES: ReadonlySet<Typ> = new Set<Typ>([
    "enrollment",
    "revocation",
    "user_key",
    "bot_policy",
    "bot_revocations",
    "agent_policy",
  ])
  const FIRST_USE_TYPES: ReadonlySet<Typ> = new Set<Typ>(["bootstrap", "enrollment"])

  export const Audience = z.string().regex(B64URL).min(1).max(128)

  export function isBoundType(typ: Typ): boolean {
    return BOUND_TYPES.has(typ)
  }

  export const Envelope = z.object({
    v: z.literal(ENVELOPE_VERSION),
    alg: z.literal(ALGORITHM),
    typ: Typ,
    kid: Kid,
    tenantId: z.string().min(1).max(128),
    userId: z.string().min(1).max(256),
    version: z.string().min(1).max(128),
    iat: z.number().int().nonnegative(),
    exp: z.number().int().nonnegative(),
    nonce: z.string().regex(NONCE_PATTERN).optional(),
    aud: Audience.optional(),
    bodySha256: z.string().regex(/^[0-9a-f]{64}$/),
    next: Link.optional(),
    chain: z.array(Link).max(MAX_CHAIN_LINKS).optional(),
    recovery: RecoveryKey.optional(),
  })
  export type Envelope = z.infer<typeof Envelope>

  export const TrustAnchor = z.object({
    v: z.literal(1),
    tenantId: z.string().min(1).max(128).optional(),
    keys: z.array(PublicKey).min(1).max(MAX_TRUSTED_KEYS),
    userId: z.string().min(1).max(256).optional(),
    recovery: PublicKey.optional(),
  })
  export type TrustAnchor = z.infer<typeof TrustAnchor>

  export type FailureReason =
    | "malformed-header"
    | "malformed-envelope"
    | "wrong-type"
    | "no-trust-anchor"
    | "tenant-mismatch"
    | "unknown-key"
    | "bad-signature"
    | "body-mismatch"
    | "expired"
    | "not-yet-valid"
    | "nonce-mismatch"
    | "user-mismatch"
    | "invalid-console-url"
    | "trust-store-unavailable"
    | "trust-store-write-failed"
    | "audience-mismatch"

  export type VerifyResult =
    | { readonly ok: true; readonly envelope: Envelope; readonly anchor: TrustAnchor; readonly pinnedNow: boolean }
    | { readonly ok: false; readonly reason: FailureReason }

  export type VerifyInput = {
    readonly header: string | null | undefined
    readonly rawBody: string
    readonly typ: Typ
    readonly anchor: TrustAnchor | null
    readonly firstUseKey?: PublicKey | null
    readonly expectedNonce?: string
    readonly expectedUserId?: string
    readonly expectedAudience?: string
    readonly nowSeconds?: number
  }

  export type GeneratedKeyPair = {
    readonly kid: string
    readonly publicKey: string
    readonly privateKeyPkcs8: string
  }

  export type SignInput = {
    readonly privateKey: SigningKey
    readonly kid: string
    readonly typ: Typ
    readonly tenantId: string
    readonly userId: string
    readonly version: string
    readonly rawBody: string
    readonly nonce?: string | null
    readonly audience?: string
    readonly next?: Link
    readonly chain?: readonly Link[]
    readonly recovery?: RecoveryKey
    readonly nowSeconds?: number
    readonly ttlSeconds?: number
  }

  export class SignatureError extends Error {
    constructor(readonly reason: FailureReason) {
      super(describeFailure(reason))
      this.name = "ConfigSignatureError"
    }
  }

  export function describeFailure(reason: FailureReason): string {
    switch (reason) {
      case "malformed-header":
        return "Config response is missing a valid x-ellmgate-config-signature header; refusing unsigned config."
      case "malformed-envelope":
        return "Config signature envelope is malformed."
      case "wrong-type":
        return "Config signature was issued for a different endpoint."
      case "no-trust-anchor":
        return "No pinned config signing key is available; re-enrol this device."
      case "tenant-mismatch":
        return "Config was signed for a different deployment than the pinned one."
      case "unknown-key":
        return "Config was signed by a key that is not pinned on this device."
      case "bad-signature":
        return "Config signature verification failed."
      case "body-mismatch":
        return "Config body does not match its signature."
      case "expired":
        return "Config signature has expired."
      case "not-yet-valid":
        return "Config signature is not yet valid; check the device clock."
      case "nonce-mismatch":
        return "Config signature does not answer this request (possible replay)."
      case "user-mismatch":
        return "Config was signed for a different user (possible replay)."
      case "invalid-console-url":
        return "The configured admin console URL is not valid."
      case "trust-store-unavailable":
        return "The pinned config signing key could not be read from the operating-system credential store."
      case "trust-store-write-failed":
        return "Could not persist the pinned config signing key in the operating-system credential store."
      case "audience-mismatch":
        return "Signed response was issued for a different device key."
    }
  }

  function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
    const copy = new Uint8Array(bytes.byteLength)
    copy.set(bytes)
    return copy.buffer
  }

  export function base64UrlEncode(bytes: Uint8Array): string {
    let binary = ""
    for (const byte of bytes) binary += String.fromCharCode(byte)
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
  }

  export function base64UrlDecode(value: string): Uint8Array | null {
    if (!B64URL.test(value)) return null
    try {
      const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((value.length + 3) % 4)
      const binary = atob(padded)
      return Uint8Array.from(binary, (char) => char.charCodeAt(0))
    } catch {
      return null
    }
  }

  function hex(bytes: Uint8Array): string {
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")
  }

  export async function sha256Hex(text: string): Promise<string> {
    const digest = await crypto.subtle.digest("SHA-256", toArrayBuffer(new TextEncoder().encode(text)))
    return hex(new Uint8Array(digest))
  }

  export async function deriveKid(publicKey: string): Promise<string | null> {
    const raw = base64UrlDecode(publicKey)
    if (!raw || raw.length !== 32) return null
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", toArrayBuffer(raw)))
    return KID_PREFIX + base64UrlEncode(digest.slice(0, 12))
  }

  const DOMAINS: Record<LinkDomain, string> = {
    config: LINK_DOMAIN,
    recovery: RECOVERY_LINK_DOMAIN,
    "recovery-rotation": RECOVERY_ROTATION_DOMAIN,
  }

  export function domainLinkMessage(
    domain: LinkDomain,
    tenantId: string,
    link: Pick<Link, "kid" | "publicKey" | "endorsedBy">,
  ): string {
    return [DOMAINS[domain], tenantId, link.kid, link.publicKey, link.endorsedBy].join("\n")
  }

  export function linkMessage(tenantId: string, link: Pick<Link, "kid" | "publicKey" | "endorsedBy">): string {
    return domainLinkMessage("config", tenantId, link)
  }

  export function newNonce(): string {
    return base64UrlEncode(crypto.getRandomValues(new Uint8Array(24)))
  }

  export function acceptableNonce(value: string | null | undefined): string | undefined {
    return value && NONCE_PATTERN.test(value) ? value : undefined
  }

  async function importPublicKey(publicKey: string): Promise<SigningKey | null> {
    const raw = base64UrlDecode(publicKey)
    if (!raw || raw.length !== 32) return null
    try {
      return await crypto.subtle.importKey("raw", toArrayBuffer(raw), { name: ALGORITHM }, false, ["verify"])
    } catch {
      return null
    }
  }

  async function verifyBytes(publicKey: string, signature: string, message: string): Promise<boolean> {
    const key = await importPublicKey(publicKey)
    const sig = base64UrlDecode(signature)
    if (!key || !sig || sig.length !== 64) return false
    try {
      return await crypto.subtle.verify(
        { name: ALGORITHM },
        key,
        toArrayBuffer(sig),
        toArrayBuffer(new TextEncoder().encode(message)),
      )
    } catch {
      return false
    }
  }

  async function signBytes(privateKey: SigningKey, message: string): Promise<string> {
    const signature = await crypto.subtle.sign(
      { name: ALGORITHM },
      privateKey,
      toArrayBuffer(new TextEncoder().encode(message)),
    )
    return base64UrlEncode(new Uint8Array(signature))
  }

  export async function generateKeyPair(): Promise<GeneratedKeyPair> {
    const pair = (await crypto.subtle.generateKey({ name: ALGORITHM }, true, ["sign", "verify"])) as {
      readonly publicKey: SigningKey
      readonly privateKey: SigningKey
    }
    const publicRaw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))
    const privatePkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey))
    const publicKey = base64UrlEncode(publicRaw)
    const kid = await deriveKid(publicKey)
    if (!kid) throw new Error("Generated config signing key is invalid")
    return { kid, publicKey, privateKeyPkcs8: base64UrlEncode(privatePkcs8) }
  }

  export async function importPrivateKey(privateKeyPkcs8: string): Promise<SigningKey> {
    const raw = base64UrlDecode(privateKeyPkcs8)
    if (!raw) throw new Error("Config signing private key is malformed")
    return crypto.subtle.importKey("pkcs8", toArrayBuffer(raw), { name: ALGORITHM }, false, ["sign"])
  }

  export async function endorse(input: {
    readonly endorserKey: SigningKey
    readonly endorserKid: string
    readonly tenantId: string
    readonly subject: PublicKey
    readonly domain?: LinkDomain
  }): Promise<Link> {
    const unsigned = { kid: input.subject.kid, publicKey: input.subject.publicKey, endorsedBy: input.endorserKid }
    const sig = await signBytes(
      input.endorserKey,
      domainLinkMessage(input.domain ?? "config", input.tenantId, unsigned),
    )
    return { ...unsigned, sig }
  }

  export async function verifyLink(
    domain: LinkDomain,
    tenantId: string,
    link: Link,
    endorserPublicKey: string,
  ): Promise<boolean> {
    if (!(await keyIsSelfConsistent(link))) return false
    return verifyBytes(endorserPublicKey, link.sig, domainLinkMessage(domain, tenantId, link))
  }

  function boundAudience(input: SignInput): string | undefined {
    if (input.audience !== undefined && !Audience.safeParse(input.audience).success) {
      throw new Error("Signed response audience is malformed")
    }
    if (!isBoundType(input.typ)) return input.audience
    if (!input.audience) throw new Error("Signed response of this type requires an audience")
    if ((input.ttlSeconds ?? DEFAULT_TTL_SECONDS) > BOUND_TTL_SECONDS) {
      throw new Error("Signed response of this type must expire within 300 seconds")
    }
    return input.audience
  }

  export async function sign(input: SignInput): Promise<string> {
    const audience = boundAudience(input)
    const iat = input.nowSeconds ?? Math.floor(Date.now() / 1000)
    const nonce = acceptableNonce(input.nonce)
    const envelope: Envelope = {
      v: ENVELOPE_VERSION,
      alg: ALGORITHM,
      typ: input.typ,
      kid: input.kid,
      tenantId: input.tenantId,
      userId: input.userId,
      version: input.version,
      iat,
      exp: iat + (input.ttlSeconds ?? DEFAULT_TTL_SECONDS),
      ...(nonce ? { nonce } : {}),
      ...(audience ? { aud: audience } : {}),
      bodySha256: await sha256Hex(input.rawBody),
      ...(input.next ? { next: input.next } : {}),
      ...(input.chain && input.chain.length > 0 ? { chain: [...input.chain] } : {}),
      ...(input.recovery ? { recovery: input.recovery } : {}),
    }
    const encoded = base64UrlEncode(new TextEncoder().encode(JSON.stringify(envelope)))
    const signature = await signBytes(input.privateKey, encoded)
    return `${encoded}.${signature}`
  }

  function parseHeader(header: string | null | undefined): { encoded: string; signature: string } | null {
    if (!header || header.length > 16_384) return null
    const parts = header.trim().split(".")
    if (parts.length !== 2) return null
    const [encoded, signature] = parts as [string, string]
    if (!B64URL.test(encoded) || !B64URL.test(signature)) return null
    return { encoded, signature }
  }

  function decodeEnvelope(encoded: string): Envelope | null {
    const bytes = base64UrlDecode(encoded)
    if (!bytes) return null
    try {
      const parsed = Envelope.safeParse(JSON.parse(new TextDecoder().decode(bytes)))
      return parsed.success ? parsed.data : null
    } catch {
      return null
    }
  }

  async function keyIsSelfConsistent(key: PublicKey): Promise<boolean> {
    return (await deriveKid(key.publicKey)) === key.kid
  }

  async function verifiedLink(tenantId: string, link: Link, trusted: ReadonlyMap<string, string>): Promise<boolean> {
    const endorser = trusted.get(link.endorsedBy)
    if (!endorser) return false
    return verifyLink("config", tenantId, link, endorser)
  }

  async function verifiedChainLink(
    tenantId: string,
    link: Link,
    trusted: ReadonlyMap<string, string>,
    recovery: PublicKey | undefined,
  ): Promise<boolean> {
    if (recovery && link.kid === recovery.kid) return false
    if (trusted.has(link.endorsedBy)) return verifiedLink(tenantId, link, trusted)
    if (!recovery || link.endorsedBy !== recovery.kid) return false
    return verifyLink("recovery", tenantId, link, recovery.publicKey)
  }

  async function extendTrust(
    tenantId: string,
    initial: ReadonlyMap<string, string>,
    chain: readonly Link[],
    recovery: PublicKey | undefined,
  ): Promise<ReadonlyMap<string, string>> {
    let trusted = new Map(initial)
    for (let pass = 0; pass < MAX_CHAIN_LINKS; pass++) {
      let grew = false
      for (const link of chain) {
        if (trusted.has(link.kid)) continue
        if (await verifiedChainLink(tenantId, link, trusted, recovery)) {
          trusted = new Map([...trusted, [link.kid, link.publicKey]])
          grew = true
        }
      }
      if (!grew) break
    }
    return trusted
  }

  async function initialKeys(
    input: VerifyInput,
    envelope: Envelope,
  ): Promise<{ keys: ReadonlyMap<string, string>; pinnedNow: boolean } | FailureReason> {
    if (input.anchor) {
      if (input.anchor.tenantId && input.anchor.tenantId !== envelope.tenantId) return "tenant-mismatch"
      return { keys: new Map(input.anchor.keys.map((key) => [key.kid, key.publicKey])), pinnedNow: false }
    }
    if (!FIRST_USE_TYPES.has(input.typ) || !input.firstUseKey) return "no-trust-anchor"
    if (!(await keyIsSelfConsistent(input.firstUseKey))) return "no-trust-anchor"
    return { keys: new Map([[input.firstUseKey.kid, input.firstUseKey.publicKey]]), pinnedNow: true }
  }

  function checkClaims(input: VerifyInput, envelope: Envelope): FailureReason | null {
    const now = input.nowSeconds ?? Math.floor(Date.now() / 1000)
    if (envelope.typ !== input.typ) return "wrong-type"
    if (envelope.exp < envelope.iat || envelope.exp - envelope.iat > MAX_LIFETIME_SECONDS) return "malformed-envelope"
    if (isBoundType(envelope.typ) && (envelope.exp - envelope.iat > BOUND_TTL_SECONDS || !envelope.aud)) {
      return "malformed-envelope"
    }
    if (envelope.iat > now + CLOCK_SKEW_SECONDS) return "not-yet-valid"
    if (now > envelope.exp + CLOCK_SKEW_SECONDS) return "expired"
    if (input.expectedNonce !== undefined && envelope.nonce !== input.expectedNonce) return "nonce-mismatch"
    if (input.expectedUserId !== undefined && envelope.userId !== input.expectedUserId) return "user-mismatch"
    if (
      isBoundType(envelope.typ) &&
      (input.expectedAudience === undefined || envelope.aud !== input.expectedAudience)
    ) {
      return "audience-mismatch"
    }
    if (input.expectedAudience !== undefined && envelope.aud !== input.expectedAudience) return "audience-mismatch"
    return null
  }

  async function rotatedRecovery(
    tenantId: string,
    pinned: PublicKey,
    announced: RecoveryKey,
  ): Promise<PublicKey | null> {
    if (announced.endorsedBy !== pinned.kid || announced.sig === undefined || announced.kid === pinned.kid) return null
    const link: Link = {
      kid: announced.kid,
      publicKey: announced.publicKey,
      endorsedBy: pinned.kid,
      sig: announced.sig,
    }
    return (await verifyLink("recovery-rotation", tenantId, link, pinned.publicKey))
      ? { kid: announced.kid, publicKey: announced.publicKey }
      : null
  }

  async function nextRecovery(
    tenantId: string,
    pinned: PublicKey | undefined,
    announced: RecoveryKey | undefined,
    signingKids: ReadonlySet<string>,
  ): Promise<PublicKey | undefined> {
    if (!announced) return pinned
    if (pinned) return (await rotatedRecovery(tenantId, pinned, announced)) ?? pinned
    if (signingKids.has(announced.kid)) return undefined
    const key = { kid: announced.kid, publicKey: announced.publicKey }
    return (await keyIsSelfConsistent(key)) ? key : undefined
  }

  async function nextAnchor(
    envelope: Envelope,
    signerKey: string,
    pinnedRecovery: PublicKey | undefined,
    previousKeys: readonly PublicKey[],
  ): Promise<TrustAnchor> {
    const current: PublicKey = { kid: envelope.kid, publicKey: signerKey }
    const signerOnly = new Map([[envelope.kid, signerKey]])
    const next =
      envelope.next &&
      envelope.next.kid !== envelope.kid &&
      (await verifiedLink(envelope.tenantId, envelope.next, signerOnly))
        ? [{ kid: envelope.next.kid, publicKey: envelope.next.publicKey }]
        : []
    const signingKids = new Set([envelope.kid, ...next.map((key) => key.kid), ...previousKeys.map((key) => key.kid)])
    const recovery = await nextRecovery(envelope.tenantId, pinnedRecovery, envelope.recovery, signingKids)
    return {
      v: 1,
      tenantId: envelope.tenantId,
      keys: [current, ...next],
      userId: envelope.userId,
      ...(recovery ? { recovery } : {}),
    }
  }

  export async function verify(input: VerifyInput): Promise<VerifyResult> {
    const header = parseHeader(input.header)
    if (!header) return { ok: false, reason: "malformed-header" }
    const envelope = decodeEnvelope(header.encoded)
    if (!envelope) return { ok: false, reason: "malformed-envelope" }
    if (envelope.typ !== input.typ) return { ok: false, reason: "wrong-type" }
    const initial = await initialKeys(input, envelope)
    if (typeof initial === "string") return { ok: false, reason: initial }
    const pinnedRecovery = input.anchor?.recovery
    const trusted = await extendTrust(envelope.tenantId, initial.keys, envelope.chain ?? [], pinnedRecovery)
    const signerKey = trusted.get(envelope.kid)
    if (!signerKey) return { ok: false, reason: "unknown-key" }
    if (!(await verifyBytes(signerKey, header.signature, header.encoded))) return { ok: false, reason: "bad-signature" }
    if ((await sha256Hex(input.rawBody)) !== envelope.bodySha256) return { ok: false, reason: "body-mismatch" }
    const claimFailure = checkClaims(input, envelope)
    if (claimFailure) return { ok: false, reason: claimFailure }
    return {
      ok: true,
      envelope,
      anchor: await nextAnchor(envelope, signerKey, pinnedRecovery, input.anchor?.keys ?? []),
      pinnedNow: initial.pinnedNow,
    }
  }

  export async function verifyOrThrow(input: VerifyInput): Promise<Extract<VerifyResult, { ok: true }>> {
    const result = await verify(input)
    if (!result.ok) throw new SignatureError(result.reason)
    return result
  }

  export function parseAnchor(raw: string | null | undefined): TrustAnchor | null {
    if (!raw) return null
    try {
      const parsed = TrustAnchor.safeParse(JSON.parse(raw))
      return parsed.success ? parsed.data : null
    } catch {
      return null
    }
  }

  export function parsePinnedKey(raw: string | null | undefined): PublicKey | null {
    if (!raw) return null
    const trimmed = raw.trim()
    const colon = /^(k1_[A-Za-z0-9_-]{16}):([A-Za-z0-9_-]{43})$/.exec(trimmed)
    if (colon) return { kid: colon[1]!, publicKey: colon[2]! }
    try {
      const parsed = PublicKey.safeParse(JSON.parse(trimmed))
      return parsed.success ? parsed.data : null
    } catch {
      return null
    }
  }

  export function anchorFromPinnedKey(key: PublicKey, tenantId?: string): TrustAnchor {
    return tenantId ? { v: 1, tenantId, keys: [key] } : { v: 1, keys: [key] }
  }
}
