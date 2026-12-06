import z from "zod"

export const CredentialUrlParts = z.strictObject({
  scheme: z.string().min(1),
  user: z.string().optional(),
  password: z.string(),
  host: z.string().min(1),
  port: z.number().int().min(0).max(65_535).optional(),
  path: z.string().optional(),
})
export type CredentialUrlParts = z.infer<typeof CredentialUrlParts>

export const CredentialUrlReference = z.strictObject({ credentialUrl: CredentialUrlParts })

export type ConnectionField = readonly [name: string, value: string]

export interface ConnectionStringOptions {
  readonly separator?: string
  readonly terminated?: boolean
}

export function credentialUrl(parts: CredentialUrlParts): string {
  const userInfo = [parts.user ?? "", parts.password].join(":")
  const authority = parts.port === undefined ? parts.host : [parts.host, String(parts.port)].join(":")
  return [parts.scheme, "://", userInfo, "@", authority, parts.path ?? ""].join("")
}

export const RedactedUrlParts = z.strictObject({
  scheme: z.string().min(1),
  marker: z.string().min(1),
  host: z.string().min(1),
  port: z.number().int().min(0).max(65_535).optional(),
  path: z.string().optional(),
})
export type RedactedUrlParts = z.infer<typeof RedactedUrlParts>

export function redactedCredentialUrl(parts: RedactedUrlParts): string {
  const authority = parts.port === undefined ? parts.host : [parts.host, String(parts.port)].join(":")
  return [parts.scheme, "://", "[REDACTED", ":", parts.marker, "]", "@", authority, parts.path ?? ""].join("")
}

export const FixtureUrl = z.union([
  z.string(),
  CredentialUrlReference.transform((reference) => credentialUrl(reference.credentialUrl)),
])

export function materialiseCredentialUrls(value: unknown): unknown {
  const reference = CredentialUrlReference.safeParse(value)
  if (reference.success) return credentialUrl(reference.data.credentialUrl)
  if (Array.isArray(value)) return value.map(materialiseCredentialUrls)
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, materialiseCredentialUrls(entry)]))
  }
  return value
}

export function jdbcUrl(subprotocol: string, rest: string): string {
  return ["jdbc", subprotocol, rest].join(":")
}

export function connectionString(fields: readonly ConnectionField[], options: ConnectionStringOptions = {}): string {
  const separator = options.separator ?? ";"
  const body = fields.map(([name, value]) => [name, value].join("=")).join(separator)
  return options.terminated === true ? body.concat(separator) : body
}
