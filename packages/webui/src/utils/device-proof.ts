export const DEVICE_PROOF_HEADER = "x-ellmgate-device-proof"

const DB_NAME = "ellmgate-device-proof"
const STORE_NAME = "keys"
const RECORD_KEY = "device-key"
const DB_VERSION = 1

const ALGORITHM: EcKeyGenParams = { name: "ECDSA", namedCurve: "P-256" }
const SIGN_PARAMS: EcdsaParams = { name: "ECDSA", hash: "SHA-256" }

export interface DeviceProofPublicJwk {
  kty: "EC"
  crv: "P-256"
  x: string
  y: string
}

export interface DeviceProofKey {
  readonly privateKey: CryptoKey
  readonly publicJwk: DeviceProofPublicJwk
}

export interface DeviceProofInput {
  readonly deviceKey: DeviceProofKey
  readonly method: string
  readonly url: string
  readonly accessToken: string
}

function base64url(bytes: Uint8Array): string {
  let binary = ""
  for (const b of bytes) binary += String.fromCharCode(b)
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

function base64urlText(text: string): string {
  return base64url(new TextEncoder().encode(text))
}

function htu(url: string): string {
  const parsed = new URL(url)
  parsed.search = ""
  parsed.hash = ""
  return parsed.toString()
}

async function accessTokenHash(accessToken: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(accessToken))
  return base64url(new Uint8Array(digest))
}

export async function signProof(input: DeviceProofInput): Promise<string> {
  const header = {
    typ: "dpop+jwt",
    alg: "ES256",
    jwk: input.deviceKey.publicJwk,
  }
  const claims = {
    jti: crypto.randomUUID(),
    htm: input.method.toUpperCase(),
    htu: htu(input.url),
    iat: Math.floor(Date.now() / 1000),
    ath: await accessTokenHash(input.accessToken),
  }

  const signingInput = `${base64urlText(JSON.stringify(header))}.${base64urlText(JSON.stringify(claims))}`
  const signature = await crypto.subtle.sign(
    SIGN_PARAMS,
    input.deviceKey.privateKey,
    new TextEncoder().encode(signingInput),
  )
  return `${signingInput}.${base64url(new Uint8Array(signature))}`
}

function toPublicJwk(jwk: JsonWebKey): DeviceProofPublicJwk {
  if (jwk.kty !== "EC" || jwk.crv !== "P-256" || typeof jwk.x !== "string" || typeof jwk.y !== "string") {
    throw new Error("unexpected device public JWK shape")
  }
  return { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y }
}

async function toDeviceKey(pair: CryptoKeyPair): Promise<DeviceProofKey> {
  const publicJwk = toPublicJwk(await crypto.subtle.exportKey("jwk", pair.publicKey))
  return { privateKey: pair.privateKey, publicJwk }
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME)
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error("indexedDB open failed"))
  })
}

function idbGet(db: IDBDatabase, key: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readonly")
    const req = tx.objectStore(STORE_NAME).get(key)
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error("indexedDB get failed"))
  })
}

function idbPut(db: IDBDatabase, key: string, value: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite")
    tx.objectStore(STORE_NAME).put(value, key)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error("indexedDB put failed"))
  })
}

interface StoredKeyPair {
  readonly privateKey: CryptoKey
  readonly publicKey: CryptoKey
}

function isStoredKeyPair(value: unknown): value is StoredKeyPair {
  if (!value || typeof value !== "object") return false
  const v = value as Record<string, unknown>
  return v.privateKey instanceof CryptoKey && v.publicKey instanceof CryptoKey
}

let deviceKeyPromise: Promise<DeviceProofKey> | null = null

export async function getDeviceKey(): Promise<DeviceProofKey> {
  if (deviceKeyPromise) return deviceKeyPromise
  deviceKeyPromise = (async () => {
    const db = await openDb()
    try {
      const existing = await idbGet(db, RECORD_KEY)
      if (isStoredKeyPair(existing)) {
        return await toDeviceKey({ privateKey: existing.privateKey, publicKey: existing.publicKey })
      }
      const pair = await crypto.subtle.generateKey(ALGORITHM, false, ["sign", "verify"])
      const record: StoredKeyPair = { privateKey: pair.privateKey, publicKey: pair.publicKey }
      await idbPut(db, RECORD_KEY, record)
      return await toDeviceKey(pair)
    } finally {
      db.close()
    }
  })().catch((err) => {
    deviceKeyPromise = null
    throw err
  })
  return deviceKeyPromise
}

export async function buildDeviceProof(method: string, url: string, accessToken: string): Promise<string> {
  const deviceKey = await getDeviceKey()
  return signProof({ deviceKey, method, url, accessToken })
}

export type DeviceProver = (method: string, url: string, accessToken: string) => Promise<string>

export async function gatewayAuthHeaders(
  method: string,
  url: string,
  accessToken: string,
  prove: DeviceProver = buildDeviceProof,
): Promise<Record<string, string>> {
  return {
    authorization: `Bearer ${accessToken}`,
    [DEVICE_PROOF_HEADER]: await prove(method.toUpperCase(), url, accessToken),
  }
}

const CALLER_CREDENTIAL_HEADERS = ["authorization", "dpop", DEVICE_PROOF_HEADER] as const

export function withoutCallerCredentials(init?: HeadersInit): Headers {
  const headers = new Headers(init)
  CALLER_CREDENTIAL_HEADERS.forEach((name) => headers.delete(name))
  return headers
}
