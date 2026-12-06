import z from "zod"

export namespace NetworkProxy {
  export const LIMITS = {
    urlMaxLength: 2048,
    bypassMaxEntries: 100,
    bypassEntryMaxLength: 253,
    labelMaxLength: 63,
    usernameMaxLength: 256,
    passwordMaxLength: 1024,
  } as const

  export const UrlErrorCode = z.enum(["invalid", "scheme", "userinfo", "path", "query", "fragment", "port", "length"])
  export type UrlErrorCode = z.infer<typeof UrlErrorCode>

  export const BypassErrorCode = z.enum(["empty", "wildcard_all", "port", "invalid", "length"])
  export type BypassErrorCode = z.infer<typeof BypassErrorCode>

  export type Result<E> = { readonly ok: true; readonly value: string } | { readonly ok: false; readonly error: E }

  const ASCII_WHITESPACE_EDGES = /^[ \t\n\f\r]+|[ \t\n\f\r]+$/g
  const PRINTABLE_ASCII = /^[\x21-\x7e]*$/
  const HTTP_SCHEME = /^https?:\/\//i
  const DOMAIN_LABEL = /^[a-z0-9_](?:[a-z0-9_-]*[a-z0-9_])?$/
  const IPV4 = /^(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/
  const IPV6_CHARACTERS = /^[0-9a-f:.]+$/
  const PREFIX = /^(?:0|[1-9]\d{0,2})$/
  const HOST_WITH_PORT = /^(.+):(\d+)$/
  const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/
  const LOCAL_HOSTS = "<local>"

  function fail<E>(error: E): Result<E> {
    return { ok: false, error }
  }

  function parse(value: string): URL | null {
    try {
      return new URL(value)
    } catch {
      return null
    }
  }

  export function canonicaliseUrl(input: string): Result<UrlErrorCode> {
    const trimmed = input.replace(ASCII_WHITESPACE_EDGES, "")
    if (trimmed.length > LIMITS.urlMaxLength) return fail("length")
    if (!PRINTABLE_ASCII.test(trimmed)) return fail("invalid")
    if (!HTTP_SCHEME.test(trimmed)) return fail("scheme")
    if (trimmed.includes("@")) return fail("userinfo")
    if (trimmed.includes("?")) return fail("query")
    if (trimmed.includes("#")) return fail("fragment")
    const url = parse(trimmed)
    if (!url || url.hostname === "") return fail("invalid")
    if (url.pathname !== "/") return fail("path")
    if (url.port === "0") return fail("port")
    return { ok: true, value: `${url.protocol}//${url.host}` }
  }

  function isIpv6(value: string): boolean {
    return IPV6_CHARACTERS.test(value) && value.includes(":") && parse(`http://[${value}]/`) !== null
  }

  function isIpAddress(value: string): boolean {
    return IPV4.test(value) || isIpv6(value)
  }

  function isDomain(value: string): boolean {
    return value.split(".").every((label) => label.length <= LIMITS.labelMaxLength && DOMAIN_LABEL.test(label))
  }

  function canonicaliseRange(value: string): Result<BypassErrorCode> {
    const [address = "", prefix = "", ...rest] = value.split("/")
    if (rest.length > 0 || !PREFIX.test(prefix)) return fail("invalid")
    const bits = Number(prefix)
    if (IPV4.test(address) && bits <= 32) return { ok: true, value }
    if (isIpv6(address) && bits <= 128) return { ok: true, value }
    return fail("invalid")
  }

  function withoutWildcard(value: string): string {
    const stripped = value.startsWith("*.") ? value.slice(2) : value.startsWith(".") ? value.slice(1) : value
    return stripped.endsWith(".") ? stripped.slice(0, -1) : stripped
  }

  export function canonicaliseBypassEntry(input: string): Result<BypassErrorCode> {
    const trimmed = input.replace(ASCII_WHITESPACE_EDGES, "")
    if (trimmed === "") return fail("empty")
    if (trimmed.length > LIMITS.bypassEntryMaxLength) return fail("length")
    const lowered = trimmed.toLowerCase()
    if (lowered === "*") return fail("wildcard_all")
    if (lowered === LOCAL_HOSTS) return { ok: true, value: LOCAL_HOSTS }
    if (!PRINTABLE_ASCII.test(lowered)) return fail("invalid")
    if (lowered.includes("/")) return canonicaliseRange(lowered)
    const unbracketed = lowered.startsWith("[") && lowered.endsWith("]") ? lowered.slice(1, -1) : lowered
    if (isIpAddress(unbracketed)) return { ok: true, value: unbracketed }
    const domain = withoutWildcard(lowered)
    if (domain !== "" && isDomain(domain)) return { ok: true, value: domain }
    const withPort = HOST_WITH_PORT.exec(lowered)
    if (withPort && (isDomain(withoutWildcard(withPort[1] ?? "")) || IPV4.test(withPort[1] ?? ""))) {
      return fail("port")
    }
    return fail("invalid")
  }

  export const Url = z.string().transform((value, ctx) => {
    const result = canonicaliseUrl(value)
    if (result.ok) return result.value
    ctx.addIssue({
      code: "custom",
      message: `Proxy URL is not valid (${result.error})`,
      params: { code: result.error },
    })
    return z.NEVER
  })

  const BypassEntry = z.string().transform((value, ctx) => {
    const result = canonicaliseBypassEntry(value)
    if (result.ok) return result.value
    ctx.addIssue({
      code: "custom",
      message: `Bypass entry is not valid (${result.error})`,
      params: { code: result.error },
    })
    return z.NEVER
  })

  export const BypassList = z
    .array(BypassEntry)
    .max(LIMITS.bypassMaxEntries)
    .transform((entries) => [...new Set(entries)])

  const printable = (max: number) =>
    z
      .string()
      .refine((value) => [...value].length >= 1 && [...value].length <= max, {
        message: `Must be between 1 and ${max} characters`,
      })
      .refine((value) => !CONTROL_CHARACTER.test(value), { message: "Must not contain control characters" })

  export const Credentials = z.strictObject({
    username: printable(LIMITS.usernameMaxLength).refine((value) => !value.includes(":"), {
      message: "The username must not contain a colon",
    }),
    password: printable(LIMITS.passwordMaxLength),
  })
  export type Credentials = z.infer<typeof Credentials>

  export const Managed = z.strictObject({
    url: Url,
    bypass: BypassList.default([]),
    credentials: Credentials.optional(),
    shareCredentialsWithTools: z.boolean().optional(),
    proxyResolvesNames: z.boolean().optional(),
  })
  export type Managed = z.infer<typeof Managed>

  export const Update = z
    .strictObject({
      enabled: z.boolean(),
      url: Url.nullable(),
      bypass: BypassList,
      credentials: Credentials.nullable().optional(),
      shareCredentialsWithTools: z.boolean().optional(),
      proxyResolvesNames: z.boolean().optional(),
    })
    .refine((update) => !update.enabled || update.url !== null, {
      message: "A proxy URL is required when the proxy is enabled",
      path: ["url"],
    })
  export type Update = z.infer<typeof Update>

  export const ErrorCode = z.enum(["proxy_credentials_required"])
  export type ErrorCode = z.infer<typeof ErrorCode>

  export const Refusal = z.object({ code: ErrorCode })

  export const Settings = z.strictObject({
    enabled: z.boolean(),
    url: z.string().nullable(),
    bypass: z.array(z.string()),
    credentialsConfigured: z.boolean(),
    shareCredentialsWithTools: z.boolean(),
    proxyResolvesNames: z.boolean(),
    updatedAt: z.string().nullable(),
  })
  export type Settings = z.infer<typeof Settings>
}
