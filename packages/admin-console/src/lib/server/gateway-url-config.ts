import { developmentTransport } from "@vindcom/platform-core/http/transport-policy"
import { z } from "zod"

export const GATEWAY_URL_KEY = "GATEWAY_URL"
const LOCAL_HTTP_KEY = "ELLMGATE_ALLOW_LOCAL_HTTP"
const RENAMED_GATEWAY_URL_KEY = "GATEWAY_PUBLIC_URL"

const GATEWAY_URL_REQUIRED =
  "GATEWAY_URL is required: set it to the URL users' devices use to reach the gateway, for example https://gateway.example.com"
const GATEWAY_URL_NOT_AN_ORIGIN =
  "GATEWAY_URL must be an http or https origin with no credentials, path, query or fragment, for example https://gateway.example.com"
const GATEWAY_URL_TLS_REQUIRED =
  "GATEWAY_URL must use HTTPS. For loopback HTTP set ELLMGATE_ENV=development and ELLMGATE_ALLOW_LOCAL_HTTP=true."
const RENAMED_ONLY =
  "GATEWAY_PUBLIC_URL was renamed to GATEWAY_URL. Set GATEWAY_URL to the URL users' devices use to reach the gateway and remove GATEWAY_PUBLIC_URL."
const RENAMED_AND_CURRENT =
  "GATEWAY_PUBLIC_URL was renamed to GATEWAY_URL and is no longer read. Remove GATEWAY_PUBLIC_URL and keep GATEWAY_URL."

const ORIGIN_SYNTAX = /^https?:\/\/[^/\\?#@\s\p{Cc}]+\/?$/iu
const LOCAL_HTTP_ORIGIN_SYNTAX = /^http:\/\/(?:127\.0\.0\.1|\[::1\])(?::\d+)?\/?$/i
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["127.0.0.1", "[::1]"])

function present(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed ? trimmed : undefined
}

function originOf(raw: string): string | undefined {
  if (!ORIGIN_SYNTAX.test(raw)) return undefined
  try {
    const url = new URL(raw)
    if (url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname) && !LOCAL_HTTP_ORIGIN_SYNTAX.test(raw)) {
      return undefined
    }
    return url.origin
  } catch {
    return undefined
  }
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

function isLocalHttpEnvironment(settings: Readonly<Record<string, string | undefined>>): boolean {
  if ((import.meta.env as { PROD?: boolean } | undefined)?.PROD === true || process.env.NODE_ENV === "production")
    return false
  return developmentTransport({ ...process.env, ...settings })
}

export const gatewayUrlEnvSchema = z
  .object({
    [GATEWAY_URL_KEY]: gatewayUrlSchema,
    ELLMGATE_ENV: z.string().optional(),
    NODE_ENV: z.string().optional(),
    [LOCAL_HTTP_KEY]: z.enum(["true", "false"]).default("false"),
  })
  .refine(
    (settings) => {
      const { protocol, hostname } = new URL(settings[GATEWAY_URL_KEY])
      return (
        protocol === "https:" ||
        (settings[LOCAL_HTTP_KEY] === "true" && isLocalHttpEnvironment(settings) && LOOPBACK_HOSTS.has(hostname))
      )
    },
    { message: GATEWAY_URL_TLS_REQUIRED, path: [GATEWAY_URL_KEY] },
  )
  .refine((settings) => settings[LOCAL_HTTP_KEY] !== "true" || isLocalHttpEnvironment(settings), {
    message: "ELLMGATE_ALLOW_LOCAL_HTTP=true is allowed only in explicit development mode.",
    path: [LOCAL_HTTP_KEY],
  })

export function requireGatewayUrl(source: Readonly<Record<string, string | undefined>>): string {
  const renamed = present(source[RENAMED_GATEWAY_URL_KEY])
  if (renamed && present(source[GATEWAY_URL_KEY])) throw new Error(RENAMED_AND_CURRENT)
  if (renamed) throw new Error(RENAMED_ONLY)
  const result = gatewayUrlEnvSchema.safeParse(source)
  if (result.success) return result.data[GATEWAY_URL_KEY]
  throw new Error(result.error.issues[0]?.message ?? GATEWAY_URL_NOT_AN_ORIGIN)
}
