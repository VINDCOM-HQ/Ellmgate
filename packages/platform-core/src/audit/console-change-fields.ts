import { CONSOLE_CHANGE_PLAIN_FIELDS } from "./console-change-plain-fields"
import { redactUrlSecrets } from "./console-change-urls"

const CREDENTIAL_FRAGMENTS = [
  "secret",
  "token",
  "password",
  "passphrase",
  "credential",
  "cookie",
  "authorization",
] as const

const BODY_FRAGMENTS = ["prompt", "content", "message", "body", "transcript"] as const

function normaliseKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, "")
}

function isBodyKey(key: string): boolean {
  const normalised = normaliseKey(key)
  return BODY_FRAGMENTS.some((fragment) => normalised.includes(fragment))
}

function isCredentialKey(key: string): boolean {
  const normalised = normaliseKey(key)
  if (normalised.endsWith("key") || normalised.endsWith("keys")) return true
  return CREDENTIAL_FRAGMENTS.some((fragment) => normalised.includes(fragment))
}

export namespace ConsoleChangeFields {
  export type Sensitivity = "plain" | "secret" | "personal" | "content" | "unlisted"

  export type Source = object

  export type Snapshot = {
    readonly values: { readonly [key: string]: unknown } | null
    readonly complete: boolean
  }

  export type Detail = {
    readonly v: 1
    readonly fields: readonly string[]
    readonly masked: readonly string[]
    readonly valuesDigest?: string
    readonly restoreOf?: string
  }

  export type DetailInput = {
    readonly before?: Source | null
    readonly after?: Source | null
    readonly keys?: readonly string[]
    readonly fields?: readonly string[]
    readonly restoreOf?: string
  }

  export const MASKED = "[MASKED]"
  export const MAX_FIELDS = 200
  export const MAX_FIELD_LENGTH = 128
  export const MAX_SNAPSHOT_BYTES = 64 * 1024

  const NESTED_DEPTH = 2
  const VALUE_DEPTH = 8
  const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/
  const SEALED_SUFFIX = /(?:Enc|Encrypted|Ciphertext|Sealed)$/
  const SECRET_SUFFIX = /(?:Hash|Digest|Iv|Nonce|Salt|Hmac)$/
  const PUBLIC_DIGEST = /(?:^d|D)efinitionHash$/
  const SETTING_SUFFIX =
    /(?:Mode|Type|Kind|Action|Enabled|Required|Count|Limit|Days|Hours|Minutes|Seconds|Scanning|Detection|Redaction|Masking|Protection)$/
  const TOKEN_MEASURE =
    /^(?:max|min|digest|input|output|total|reasoning|context|completion|cached|prompt)tokens?(?:limit|budget|cap|count)?$|^tokens?(?:limit|budget|cap|count|usage|cost|price)$|per[a-z0-9]*tokens?$|tokens?per[a-z0-9]+$/

  const BOOKKEEPING = new Set(["id", "tenantId", "createdAt", "updatedAt", "createdBy", "updatedBy"])

  const SECRET_FRAGMENTS = [
    "webhook",
    "privatekey",
    "signing",
    "hmac",
    "otp",
    "recoverycode",
    "connectionstring",
    "dsn",
    "salt",
    "ciphertext",
    "sealed",
  ] as const

  const PERSONAL_FRAGMENTS = [
    "email",
    "phone",
    "mobile",
    "firstname",
    "lastname",
    "fullname",
    "displayname",
    "givenname",
    "familyname",
    "surname",
    "username",
    "userprincipalname",
    "address",
    "birth",
    "nationalid",
    "avatar",
    "photo",
    "replyto",
    "keyword",
  ] as const

  const CONTENT_FRAGMENTS = ["reason", "note", "comment", "justification"] as const

  const NOT_CONTENT_FRAGMENTS = ["reasoning"] as const

  const CONFIGURATION_TEXT: Readonly<Record<string, RegExp>> = {
    policies: /^rules(?:\.|$)/,
  }

  const PERSONAL_NAME_RESOURCES = new Set([
    "user",
    "users",
    "user_memory",
    "user_memory_profile",
    "user_behaviour_profile",
  ])

  function normalise(key: string): string {
    return key.toLowerCase().replace(/[^a-z0-9]/g, "")
  }

  export function fieldName(key: string): string {
    const logical = key.replace(SEALED_SUFFIX, "")
    return logical.length > 0 ? logical : key
  }

  function isSecretSuffix(segment: string): boolean {
    return SEALED_SUFFIX.test(segment) || (SECRET_SUFFIX.test(segment) && !PUBLIC_DIGEST.test(segment))
  }

  function isSettingName(segment: string): boolean {
    return SETTING_SUFFIX.test(segment) || TOKEN_MEASURE.test(normalise(segment))
  }

  function isContentFragment(normalised: string): boolean {
    if (NOT_CONTENT_FRAGMENTS.some((fragment) => normalised.includes(fragment))) return false
    return CONTENT_FRAGMENTS.some((fragment) => normalised.includes(fragment))
  }

  function segmentSensitivity(resource: string, segment: string): Sensitivity {
    const normalised = normalise(segment)
    if (isSecretSuffix(segment)) return "secret"
    if (isSettingName(segment)) return "plain"
    if (SECRET_FRAGMENTS.some((fragment) => normalised.includes(fragment))) return "secret"
    if (isBodyKey(segment)) return "content"
    if (isCredentialKey(segment)) return "secret"
    if (PERSONAL_FRAGMENTS.some((fragment) => normalised.includes(fragment))) return "personal"
    if (isContentFragment(normalised)) return "content"
    if (normalised === "name" && PERSONAL_NAME_RESOURCES.has(resource)) return "personal"
    return "plain"
  }

  function configurationText(resource: string, path: string, sensitivity: Sensitivity): Sensitivity {
    if (sensitivity === "secret") return sensitivity
    const text = Object.hasOwn(CONFIGURATION_TEXT, resource) ? CONFIGURATION_TEXT[resource] : undefined
    return text?.test(path) ? "plain" : sensitivity
  }

  export function plainFields(resource: string): readonly string[] {
    return Object.hasOwn(CONSOLE_CHANGE_PLAIN_FIELDS, resource) ? (CONSOLE_CHANGE_PLAIN_FIELDS[resource] ?? []) : []
  }

  function isListed(resource: string, path: string): boolean {
    return plainFields(resource).some((listed) => path === listed || path.startsWith(`${listed}.`))
  }

  function leadsToListed(resource: string, path: string): boolean {
    return plainFields(resource).some((listed) => listed.startsWith(`${path}.`))
  }

  function namedSensitivity(resource: string, path: string): Sensitivity {
    for (const segment of path.split(".")) {
      const sensitivity = configurationText(resource, path, segmentSensitivity(resource, segment))
      if (sensitivity !== "plain") return sensitivity
    }
    return "plain"
  }

  export function classify(resource: string, path: string): Sensitivity {
    const named = namedSensitivity(resource, path)
    if (named !== "plain") return named
    return isListed(resource, path) ? "plain" : "unlisted"
  }

  export function isMasked(resource: string, path: string): boolean {
    return classify(resource, path) !== "plain"
  }

  function isPartlyListed(resource: string, path: string): boolean {
    return namedSensitivity(resource, path) === "plain" && !isListed(resource, path) && leadsToListed(resource, path)
  }

  function isPlainObject(value: unknown): value is { readonly [key: string]: unknown } {
    return typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date)
  }

  function readKey(source: Source | null | undefined, key: string): unknown {
    if (!source || !(key in source)) return undefined
    return (source as { readonly [key: string]: unknown })[key]
  }

  function canonical(value: unknown, depth: number): unknown {
    if (value === undefined || value === null) return null
    if (value instanceof Date) return value.toISOString()
    if (typeof value === "bigint") return value.toString()
    if (typeof value === "function" || typeof value === "symbol") return null
    if (depth > VALUE_DEPTH) return null
    if (Array.isArray(value)) return value.map((item) => canonical(item, depth + 1))
    if (isPlainObject(value)) {
      return Object.fromEntries(
        Object.keys(value)
          .sort()
          .filter((key) => value[key] !== undefined)
          .map((key) => [key, canonical(value[key], depth + 1)]),
      )
    }
    return value
  }

  export function canonicalJson(value: unknown): string {
    return JSON.stringify(canonical(value, 0)) ?? "null"
  }

  function same(left: unknown, right: unknown): boolean {
    return canonicalJson(left) === canonicalJson(right)
  }

  function topLevelKeys(
    before: Source | null | undefined,
    after: Source | null | undefined,
    keys: readonly string[] | undefined,
  ): string[] {
    const candidates = keys ?? [...new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])]
    return candidates.filter((key) => !BOOKKEEPING.has(key))
  }

  type Descends = (path: string) => boolean

  function nestedChanges(prefix: string, before: unknown, after: unknown, depth: number, descends: Descends): string[] {
    if (same(before, after)) return []
    if (depth >= NESTED_DEPTH || !isPlainObject(before) || !isPlainObject(after) || !descends(prefix)) return [prefix]
    const nestedKeys = [...new Set([...Object.keys(before), ...Object.keys(after)])]
    if (!nestedKeys.every((key) => IDENTIFIER.test(key))) return [prefix]
    const changed = nestedKeys.flatMap((key) =>
      nestedChanges(`${prefix}.${key}`, before[key], after[key], depth + 1, descends),
    )
    return changed.length > 0 ? changed : [prefix]
  }

  function descendsInto(resource: string | undefined): Descends {
    if (resource === undefined) return () => true
    return (path) => isListed(resource, path) || leadsToListed(resource, path)
  }

  function boundedName(name: string): string {
    return name.length > MAX_FIELD_LENGTH ? name.slice(0, MAX_FIELD_LENGTH) : name
  }

  export function changedFields(
    before: Source | null | undefined,
    after: Source | null | undefined,
    keys?: readonly string[],
    resource?: string,
  ): string[] {
    const descends = descendsInto(resource)
    const changed = topLevelKeys(before, after, keys).flatMap((key) => {
      const name = fieldName(key)
      if (!IDENTIFIER.test(name)) return []
      const previous = readKey(before, key)
      const next = readKey(after, key)
      if (isSecretSuffix(key)) return same(previous, next) ? [] : [name]
      return nestedChanges(name, previous, next, 0, descends)
    })
    return [...new Set(changed.map(boundedName))].slice(0, MAX_FIELDS)
  }

  export function mergeFields(...lists: ReadonlyArray<readonly string[] | undefined>): string[] {
    const merged = lists
      .flatMap((list) => list ?? [])
      .map((name) => name.trim())
      .filter((name) => name.length > 0 && name.split(".").every((segment) => IDENTIFIER.test(segment)))
      .map(boundedName)
    return [...new Set(merged)].slice(0, MAX_FIELDS)
  }

  function hasValue(value: unknown): boolean {
    if (value === null || value === undefined) return false
    if (typeof value === "string") return value.length > 0
    if (Array.isArray(value)) return value.length > 0
    if (isPlainObject(value)) return Object.keys(value).length > 0
    return true
  }

  function isContainer(value: unknown): boolean {
    return Array.isArray(value) || isPlainObject(value)
  }

  function maskContainer(resource: string, path: string, value: unknown, depth: number): unknown {
    if (depth > VALUE_DEPTH) return MASKED
    if (Array.isArray(value)) return value.map((item) => maskValue(resource, path, item, depth + 1))
    if (!isPlainObject(value)) return MASKED
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .filter((key) => value[key] !== undefined)
        .map((key) => [key, maskValue(resource, `${path}.${key}`, value[key], depth + 1)]),
    )
  }

  function maskValue(resource: string, path: string, value: unknown, depth: number): unknown {
    if (typeof value === "boolean") return value
    if (isContainer(value) && isPartlyListed(resource, path)) return maskContainer(resource, path, value, depth)
    if (isMasked(resource, path)) return hasValue(value) ? MASKED : null
    if (value === undefined || value === null) return null
    if (value instanceof Date) return value.toISOString()
    if (typeof value === "bigint") return value.toString()
    if (typeof value === "function" || typeof value === "symbol") return null
    if (typeof value === "string") return redactUrlSecrets(value, MASKED)
    if (isContainer(value)) return maskContainer(resource, path, value, depth)
    return value
  }

  function containsMasked(value: unknown): boolean {
    if (typeof value === "string") return value.includes(MASKED)
    if (Array.isArray(value)) return value.some(containsMasked)
    if (isPlainObject(value)) return Object.values(value).some(containsMasked)
    return false
  }

  function valueAt(values: { readonly [key: string]: unknown } | null, path: string): unknown {
    return path
      .split(".")
      .reduce<unknown>((current, segment) => (isPlainObject(current) ? current[segment] : undefined), values)
  }

  export function snapshot(resource: string, record: Source | null | undefined, keys?: readonly string[]): Snapshot {
    if (!record) return { values: null, complete: true }
    const entries = topLevelKeys(record, null, keys)
      .filter((key) => key in record)
      .flatMap((key) => {
        const name = fieldName(key)
        if (!IDENTIFIER.test(name)) return []
        const value = readKey(record, key)
        if (isSecretSuffix(key)) return [[name, hasValue(value) ? MASKED : null]]
        return [[name, maskValue(resource, name, value, 0)]]
      })
    const values = Object.fromEntries(entries)
    if (new TextEncoder().encode(JSON.stringify(values)).byteLength > MAX_SNAPSHOT_BYTES) {
      return { values: null, complete: false }
    }
    return { values, complete: true }
  }

  function sealedNames(before: Source | null | undefined, after: Source | null | undefined): Set<string> {
    const keys = [...Object.keys(before ?? {}), ...Object.keys(after ?? {})]
    return new Set(keys.filter((key) => isSecretSuffix(key)).map(fieldName))
  }

  function hidesValue(resource: string, field: string, snapshots: readonly Snapshot[]): boolean {
    if (isPartlyListed(resource, field)) return snapshots.some((taken) => containsMasked(valueAt(taken.values, field)))
    if (isMasked(resource, field)) return true
    return snapshots.some((taken) => containsMasked(valueAt(taken.values, field)))
  }

  export function changeDetail(resource: string, input: DetailInput): Detail {
    const fields = mergeFields(changedFields(input.before, input.after, input.keys, resource), input.fields)
    const sealed = sealedNames(input.before, input.after)
    const snapshots = [snapshot(resource, input.before, input.keys), snapshot(resource, input.after, input.keys)]
    return {
      v: 1,
      fields,
      masked: fields.filter(
        (field) => sealed.has(field.split(".")[0] ?? field) || hidesValue(resource, field, snapshots),
      ),
      ...(input.restoreOf ? { restoreOf: input.restoreOf } : {}),
    }
  }

  export type SourceDiff = {
    readonly before: { readonly [key: string]: unknown } | null
    readonly after: { readonly [key: string]: unknown } | null
    readonly changed: readonly string[]
  }

  export function pick(
    source: Source | null | undefined,
    keys: readonly string[],
  ): { readonly [key: string]: unknown } | null {
    if (!source) return null
    return Object.fromEntries(keys.filter((key) => key in source).map((key) => [key, readKey(source, key)]))
  }

  export function diff(
    before: Source | null | undefined,
    after: Source | null | undefined,
    keys: readonly string[],
  ): SourceDiff {
    return {
      before: pick(before, keys),
      after: pick(after, keys),
      changed: keys.filter((key) => !same(readKey(before, key), readKey(after, key))),
    }
  }
}
