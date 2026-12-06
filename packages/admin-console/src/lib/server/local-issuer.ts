import { eq } from "drizzle-orm"
import { db } from "#db"
import { localIssuerKeyTable } from "#schema"
import { Encryption } from "@vindcom/platform-core/security/encryption"
import { env } from "#runtime-env"

const RSA_SIGN_PARAMS = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" } as const

export interface PublicJwk {
  kty?: string
  n?: string
  e?: string
  alg: string
  use: string
  kid: string
}

export interface ActiveSigningKey {
  kid: string
  alg: "RS256"
  privateKey: CryptoKey
  publicJwk: PublicJwk
}

interface CachedSigningKey {
  key: ActiveSigningKey
  privateKeyEnc: string
}

let cached: CachedSigningKey | null = null

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(bytes.byteLength)
  new Uint8Array(buffer).set(bytes)
  return buffer
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ""
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

function base64UrlToBytes(value: string): Uint8Array {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/")
  const padded = normalized.length % 4 === 0 ? normalized : normalized + "=".repeat(4 - (normalized.length % 4))
  return base64ToBytes(padded)
}

function jsonToBase64Url(value: unknown): string {
  return bytesToBase64Url(new TextEncoder().encode(JSON.stringify(value)))
}

async function jwkThumbprint(jwk: JsonWebKey): Promise<string> {
  const canonical = JSON.stringify({ e: jwk.e, kty: jwk.kty, n: jwk.n })
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical))
  return bytesToBase64Url(new Uint8Array(digest))
}

async function generateAndStore(): Promise<CachedSigningKey> {
  const pair = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  )

  const exportedPublic = await crypto.subtle.exportKey("jwk", pair.publicKey)
  const kid = await jwkThumbprint(exportedPublic)
  const publicJwk: PublicJwk = {
    kty: exportedPublic.kty,
    n: exportedPublic.n,
    e: exportedPublic.e,
    alg: "RS256",
    use: "sig",
    kid,
  }

  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey))
  const privateKeyEnc = await Encryption.encrypt(bytesToBase64(pkcs8), env().ENCRYPTION_KEY)

  await db()
    .insert(localIssuerKeyTable)
    .values({ kid, alg: "RS256", privateKeyEnc, publicJwk, active: true })
    .onConflictDoNothing()

  return { key: { kid, alg: "RS256", privateKey: pair.privateKey, publicJwk }, privateKeyEnc }
}

async function loadActiveKey(): Promise<CachedSigningKey> {
  if (cached) return cached

  const [row] = await db().select().from(localIssuerKeyTable).where(eq(localIssuerKeyTable.active, true)).limit(1)
  if (row) {
    const pkcs8 = base64ToBytes(await Encryption.decrypt(row.privateKeyEnc, env().ENCRYPTION_KEY))
    const privateKey = await crypto.subtle.importKey("pkcs8", toArrayBuffer(pkcs8), RSA_SIGN_PARAMS, false, ["sign"])
    cached = {
      key: { kid: row.kid, alg: "RS256", privateKey, publicJwk: row.publicJwk as PublicJwk },
      privateKeyEnc: row.privateKeyEnc,
    }
    return cached
  }

  cached = await generateAndStore()
  return cached
}

async function ensureActiveKeyPersisted(entry: CachedSigningKey): Promise<void> {
  await db()
    .insert(localIssuerKeyTable)
    .values({
      kid: entry.key.kid,
      alg: "RS256",
      privateKeyEnc: entry.privateKeyEnc,
      publicJwk: entry.key.publicJwk,
      active: true,
    })
    .onConflictDoNothing()
}

export async function getActiveSigningKey(): Promise<ActiveSigningKey> {
  return (await loadActiveKey()).key
}

export async function getPublicJwks(): Promise<{ keys: PublicJwk[] }> {
  const active = await loadActiveKey()
  await ensureActiveKeyPersisted(active)
  const rows = await db()
    .select({ publicJwk: localIssuerKeyTable.publicJwk })
    .from(localIssuerKeyTable)
    .where(eq(localIssuerKeyTable.active, true))
  const keys = rows.map((r) => r.publicJwk as PublicJwk)
  if (!keys.some((k) => k.kid === active.key.kid)) keys.push(active.key.publicJwk)
  return { keys }
}

export async function verifyLocalSignature(token: string, expectedTyp?: string): Promise<Record<string, unknown>> {
  const parts = token.split(".")
  if (parts.length !== 3) throw new Error("malformed token")
  const headerB64 = parts[0]!
  const payloadB64 = parts[1]!
  const sigB64 = parts[2]!

  const header = JSON.parse(new TextDecoder().decode(base64UrlToBytes(headerB64))) as {
    alg?: string
    kid?: string
    typ?: string
  }
  if (header.alg !== "RS256") throw new Error("unexpected algorithm")
  if (expectedTyp !== undefined && header.typ !== expectedTyp) throw new Error("unexpected token type")

  const key = await getActiveSigningKey()
  if (header.kid !== key.kid) throw new Error("unknown signing key")

  const publicKey = await crypto.subtle.importKey(
    "jwk",
    { kty: "RSA", n: key.publicJwk.n, e: key.publicJwk.e, alg: "RS256", ext: true },
    RSA_SIGN_PARAMS,
    false,
    ["verify"],
  )
  const valid = await crypto.subtle.verify(
    RSA_SIGN_PARAMS,
    publicKey,
    toArrayBuffer(base64UrlToBytes(sigB64)),
    new TextEncoder().encode(`${headerB64}.${payloadB64}`),
  )
  if (!valid) throw new Error("invalid signature")

  const payload: unknown = JSON.parse(new TextDecoder().decode(base64UrlToBytes(payloadB64)))
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) throw new Error("malformed claims")
  return payload as Record<string, unknown>
}

export async function signLocalJwt(payload: Readonly<Record<string, unknown>>, typ: string): Promise<string> {
  const active = await loadActiveKey()
  await ensureActiveKeyPersisted(active)
  const header = { alg: "RS256", kid: active.key.kid, typ }
  const signingInput = `${jsonToBase64Url(header)}.${jsonToBase64Url(payload)}`
  const signature = await crypto.subtle.sign(
    RSA_SIGN_PARAMS,
    active.key.privateKey,
    new TextEncoder().encode(signingInput),
  )
  return `${signingInput}.${bytesToBase64Url(new Uint8Array(signature))}`
}
