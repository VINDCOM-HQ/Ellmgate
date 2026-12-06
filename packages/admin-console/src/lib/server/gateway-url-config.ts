import { z } from "zod"

export const GATEWAY_URL_KEY = "GATEWAY_URL"
const RENAMED_GATEWAY_URL_KEY = "GATEWAY_PUBLIC_URL"

const GATEWAY_URL_REQUIRED =
  "GATEWAY_URL is required: set it to the URL users' devices use to reach the gateway, for example https://gateway.example.com"
const GATEWAY_URL_NOT_AN_ORIGIN =
  "GATEWAY_URL must be an http or https origin with no credentials, path, query or fragment, for example https://gateway.example.com"
const RENAMED_ONLY =
  "GATEWAY_PUBLIC_URL was renamed to GATEWAY_URL. Set GATEWAY_URL to the URL users' devices use to reach the gateway and remove GATEWAY_PUBLIC_URL."
const RENAMED_AND_CURRENT =
  "GATEWAY_PUBLIC_URL was renamed to GATEWAY_URL and is no longer read. Remove GATEWAY_PUBLIC_URL and keep GATEWAY_URL."

const ORIGIN_PROTOCOLS: ReadonlySet<string> = new Set(["http:", "https:"])

function present(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed ? trimmed : undefined
}

function originOf(raw: string): string | undefined {
  if (raw.includes("?") || raw.includes("#")) return undefined
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    return undefined
  }
  const isOrigin =
    ORIGIN_PROTOCOLS.has(parsed.protocol) &&
    parsed.hostname.length > 0 &&
    parsed.username.length === 0 &&
    parsed.password.length === 0 &&
    parsed.pathname === "/"
  return isOrigin ? parsed.origin : undefined
}

export const gatewayUrlSchema = z.preprocess(
  (value) => (typeof value === "string" ? present(value) : value),
  z.string({ error: GATEWAY_URL_REQUIRED }).transform((value, context) => {
    const origin = originOf(value)
    if (origin) return origin
    context.addIssue({ code: "custom", message: GATEWAY_URL_NOT_AN_ORIGIN })
    return z.NEVER
  }),
)

export function requireGatewayUrl(source: Readonly<Record<string, string | undefined>>): string {
  const renamed = present(source[RENAMED_GATEWAY_URL_KEY])
  if (renamed && present(source[GATEWAY_URL_KEY])) throw new Error(RENAMED_AND_CURRENT)
  if (renamed) throw new Error(RENAMED_ONLY)
  const result = gatewayUrlSchema.safeParse(source[GATEWAY_URL_KEY])
  if (result.success) return result.data
  throw new Error(result.error.issues[0]?.message ?? GATEWAY_URL_NOT_AN_ORIGIN)
}
