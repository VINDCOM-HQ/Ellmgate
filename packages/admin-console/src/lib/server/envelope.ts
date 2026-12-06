import { Encryption } from "@vindcom/platform-core/security/encryption"

const ENVELOPE_PREFIX = "ek1:"
export const ENVELOPE_V2_PREFIX = "ek2:"
export const LEGACY_KEY_VERSION = 1
export const MAX_KEY_VERSION = 999_999

const PREFIX_LENGTH = ENVELOPE_PREFIX.length
const KEY_LABEL = /^k([1-9][0-9]{0,5}):/
const BASE64_BODY = /^[A-Za-z0-9+/]+={0,2}$/

export type EnvelopeFormat = "ek1" | "ek2"

export type ParsedEnvelope = {
  readonly format: EnvelopeFormat
  readonly keyVersion: number
  readonly body: string
}

function formatOf(ciphertext: string): EnvelopeFormat | null {
  if (ciphertext.startsWith(ENVELOPE_PREFIX)) return "ek1"
  if (ciphertext.startsWith(ENVELOPE_V2_PREFIX)) return "ek2"
  return null
}

function isKeyVersion(version: number): boolean {
  return Number.isSafeInteger(version) && version >= LEGACY_KEY_VERSION && version <= MAX_KEY_VERSION
}

export function parseEnvelope(ciphertext: string): ParsedEnvelope | null {
  const format = formatOf(ciphertext)
  if (!format) return null
  const rest = ciphertext.slice(PREFIX_LENGTH)
  const label = KEY_LABEL.exec(rest)
  if (!label) return BASE64_BODY.test(rest) ? { format, keyVersion: LEGACY_KEY_VERSION, body: rest } : null
  const keyVersion = Number(label[1])
  const body = rest.slice(label[0].length)
  if (keyVersion === LEGACY_KEY_VERSION || !isKeyVersion(keyVersion) || !BASE64_BODY.test(body)) return null
  return { format, keyVersion, body }
}

export function envelopeKeyVersion(ciphertext: string): number {
  const parsed = parseEnvelope(ciphertext)
  if (!parsed) throw new Error("Not a tenant data key envelope")
  return parsed.keyVersion
}

function keyLabel(keyVersion: number): string {
  if (!isKeyVersion(keyVersion)) throw new Error("Invalid tenant data key version")
  return keyVersion === LEGACY_KEY_VERSION ? "" : `k${keyVersion}:`
}

export function envelopeLabelPatterns(keyVersion: number): readonly [string, string] {
  if (keyVersion === LEGACY_KEY_VERSION) throw new Error("Version 1 envelopes carry no label")
  const label = keyLabel(keyVersion)
  return [`${ENVELOPE_PREFIX}${label}%`, `${ENVELOPE_V2_PREFIX}${label}%`]
}

export function envelopePrefixPatterns(): readonly [string, string] {
  return [`${ENVELOPE_PREFIX}%`, `${ENVELOPE_V2_PREFIX}%`]
}

function bodyFor(ciphertext: string, format: EnvelopeFormat, refusal: string): string {
  const parsed = parseEnvelope(ciphertext)
  if (!parsed || parsed.format !== format) throw new Error(refusal)
  return parsed.body
}

export function isEnvelope(ciphertext: string | null | undefined): boolean {
  return typeof ciphertext === "string" && ciphertext.startsWith(ENVELOPE_PREFIX)
}

export async function encryptWithDek(
  value: Record<string, unknown>,
  dekHex: string,
  keyVersion: number = LEGACY_KEY_VERSION,
): Promise<string> {
  const label = keyLabel(keyVersion)
  return ENVELOPE_PREFIX + label + (await Encryption.encrypt(JSON.stringify(value), dekHex))
}

export async function decryptWithDek<T = Record<string, unknown>>(ciphertext: string, dekHex: string): Promise<T> {
  const body = bodyFor(
    ciphertext,
    "ek1",
    "Envelope v1 required: refusing to decrypt a value without the envelope prefix",
  )
  return JSON.parse(await Encryption.decrypt(body, dekHex)) as T
}

export function isEnvelopeV2(ciphertext: string | null | undefined): boolean {
  return typeof ciphertext === "string" && ciphertext.startsWith(ENVELOPE_V2_PREFIX)
}

export async function encryptWithDekAad(
  value: Record<string, unknown>,
  dekHex: string,
  additionalData: Uint8Array,
  keyVersion: number = LEGACY_KEY_VERSION,
): Promise<string> {
  const label = keyLabel(keyVersion)
  const bound = bindEnvelopeVersion(additionalData)
  return ENVELOPE_V2_PREFIX + label + (await Encryption.encryptAad(JSON.stringify(value), dekHex, bound))
}

export async function decryptWithDekAad<T = Record<string, unknown>>(
  ciphertext: string,
  dekHex: string,
  additionalData: Uint8Array,
): Promise<T> {
  const body = bodyFor(
    ciphertext,
    "ek2",
    "Envelope v2 required: refusing to decrypt a non-v2 envelope on the AAD-bound path",
  )
  const bound = bindEnvelopeVersion(additionalData)
  return JSON.parse(await Encryption.decryptAad(body, dekHex, bound)) as T
}

function bindEnvelopeVersion(additionalData: Uint8Array): Uint8Array {
  if (additionalData.length === 0) {
    throw new Error("Envelope v2 requires non-empty additional authenticated data")
  }
  const version = new TextEncoder().encode(ENVELOPE_V2_PREFIX)
  const bound = new Uint8Array(version.length + additionalData.length)
  bound.set(version, 0)
  bound.set(additionalData, version.length)
  return bound
}
