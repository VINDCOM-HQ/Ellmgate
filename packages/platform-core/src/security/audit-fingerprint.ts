import { createHash, createHmac, hkdfSync } from "node:crypto"
import z from "zod"
import { AuditFingerprintWire } from "./audit-fingerprint-wire"

export namespace AuditFingerprint {
  export const DERIVED_ALGORITHM = "hkdf-hmac-sha256"
  export const KEYED_ALGORITHM = "hmac-sha256"
  export const LEGACY_ALGORITHM = "sha256"
  export const WIRE_SCHEME = AuditFingerprintWire.SCHEME
  export const KEY_BYTES = AuditFingerprintWire.KEY_BYTES
  export const MAX_VERSION = AuditFingerprintWire.MAX_VERSION
  export const MAX_VALUE_CHARS = 4096
  export const MAX_VALUES = 64
  export const MAX_USERNAME_CHARS = 1024

  const FIELD_SEPARATOR = String.fromCharCode(0x1e)
  const PATTERN_DOMAIN = "ellmgate-audit-pattern-v1\n"
  const USERNAME_DOMAIN = "ellmgate-audit-username-v1\n"
  const DERIVED_DOMAINS = { pattern: "ellmgate-audit-pattern-v2\n", username: "ellmgate-audit-username-v2\n" } as const
  const DERIVATION_SALT = "ellmgate-audit-fingerprint-v2"
  const DERIVATION_INFO = {
    pattern: "ellmgate-audit-fingerprint-pattern-key",
    username: "ellmgate-audit-fingerprint-username-key",
  } as const
  const HEX_DIGEST = /^[0-9a-f]{64}$/
  const DERIVED = /^hkdf-hmac-sha256:v([1-9][0-9]{0,6}):([0-9a-f]{64})$/
  const KEYED = /^hmac-sha256:v([1-9][0-9]{0,6}):([0-9a-f]{64})$/
  const LEGACY = /^sha256:([0-9a-f]{64})$/

  export const Kind = z.enum(["pattern", "username"])
  export type Kind = z.infer<typeof Kind>

  export const Version = AuditFingerprintWire.Version

  export const WireKey = AuditFingerprintWire.WireKey
  export type WireKey = AuditFingerprintWire.WireKey

  export type Key = { readonly version: number; readonly material: Uint8Array }

  export type Parsed =
    | {
        readonly algorithm: typeof DERIVED_ALGORITHM | typeof KEYED_ALGORITHM
        readonly version: number
        readonly digest: string
      }
    | { readonly algorithm: typeof LEGACY_ALGORITHM; readonly digest: string }

  export const Value = z.string().refine((value) => parse(value) !== null, "Not an audit fingerprint")

  export function keyFromWire(wire: WireKey): Key {
    const material = new Uint8Array(Buffer.from(wire.key, "base64url"))
    if (material.length !== KEY_BYTES) throw new Error("An audit fingerprint key must be 32 bytes")
    return { version: wire.version, material }
  }

  export function keyToWire(key: Key): WireKey {
    return { scheme: WIRE_SCHEME, version: key.version, key: Buffer.from(key.material).toString("base64url") }
  }

  export function purposeKey(root: Key, purpose: Kind): Key {
    const derived = hkdfSync("sha256", root.material, DERIVATION_SALT, DERIVATION_INFO[purpose], KEY_BYTES)
    return { version: root.version, material: new Uint8Array(derived) }
  }

  export function newSecret(): Uint8Array {
    return crypto.getRandomValues(new Uint8Array(KEY_BYTES))
  }

  export function normaliseUsername(username: string): string {
    return username.slice(0, MAX_USERNAME_CHARS).trim().toLowerCase()
  }

  export function isPatternValue(value: string): boolean {
    return !value.includes(FIELD_SEPARATOR)
  }

  function patternMessage(values: readonly string[]): string | undefined {
    if (values.length === 0 || !values.every(isPatternValue)) return undefined
    return values.join(FIELD_SEPARATOR)
  }

  function hmacHex(key: Key, domain: string, message: string): string {
    return createHmac("sha256", key.material).update(domain, "utf8").update(message, "utf8").digest("hex")
  }

  function derived(key: Key, purpose: Kind, message: string): string {
    return `${DERIVED_ALGORITHM}:v${key.version}:${hmacHex(key, DERIVED_DOMAINS[purpose], message)}`
  }

  function keyed(key: Key, domain: string, message: string): string {
    return `${KEYED_ALGORITHM}:v${key.version}:${hmacHex(key, domain, message)}`
  }

  function legacy(message: string): string {
    return `${LEGACY_ALGORITHM}:${createHash("sha256").update(message, "utf8").digest("hex")}`
  }

  export function pattern(patternKey: Key, values: readonly string[]): string | undefined {
    const message = patternMessage(values)
    return message === undefined ? undefined : derived(patternKey, "pattern", message)
  }

  export function username(usernameKey: Key, value: string): string {
    return derived(usernameKey, "username", normaliseUsername(value))
  }

  export function keyedPatternV1(root: Key, values: readonly string[]): string | undefined {
    const message = patternMessage(values)
    return message === undefined ? undefined : keyed(root, PATTERN_DOMAIN, message)
  }

  export function keyedUsernameV1(root: Key, value: string): string {
    return keyed(root, USERNAME_DOMAIN, normaliseUsername(value))
  }

  export function legacyPattern(values: readonly string[]): string | undefined {
    const message = patternMessage(values)
    return message === undefined ? undefined : legacy(message)
  }

  export function legacyUsername(value: string): string {
    return createHash("sha256").update(normaliseUsername(value), "utf8").digest("hex")
  }

  function rootCandidates(kind: Kind, root: Key, values: readonly string[]): string[] {
    const purpose = purposeKey(root, kind)
    if (kind === "pattern") {
      return [pattern(purpose, values), keyedPatternV1(root, values)].flatMap((value) => value ?? [])
    }
    return [...values.map((value) => username(purpose, value)), ...values.map((value) => keyedUsernameV1(root, value))]
  }

  export function candidates(kind: Kind, roots: readonly Key[], values: readonly string[]): string[] {
    const fromKeys = roots.flatMap((root) => rootCandidates(kind, root, values))
    const fromLegacy =
      kind === "pattern" ? [legacyPattern(values)].flatMap((value) => value ?? []) : values.map(legacyUsername)
    return [...fromKeys, ...fromLegacy]
  }

  function versioned(
    algorithm: typeof DERIVED_ALGORITHM | typeof KEYED_ALGORITHM,
    match: RegExpExecArray,
  ): Parsed | null {
    const version = Version.safeParse(Number(match[1]))
    return version.success ? { algorithm, version: version.data, digest: match[2] ?? "" } : null
  }

  export function parse(value: string): Parsed | null {
    const derivedMatch = DERIVED.exec(value)
    if (derivedMatch) return versioned(DERIVED_ALGORITHM, derivedMatch)
    const keyedMatch = KEYED.exec(value)
    if (keyedMatch) return versioned(KEYED_ALGORITHM, keyedMatch)
    const legacyMatch = LEGACY.exec(value)
    if (legacyMatch) return { algorithm: LEGACY_ALGORITHM, digest: legacyMatch[1] ?? "" }
    if (HEX_DIGEST.test(value)) return { algorithm: LEGACY_ALGORITHM, digest: value }
    return null
  }
}
