import z from "zod"

export namespace ConsoleUrl {
  export const MAX_LENGTH = 2048
  export const MAX_HOST_LENGTH = 253
  export const MAX_LABEL_LENGTH = 63

  export const ErrorCode = z.enum([
    "invalid",
    "scheme",
    "userinfo",
    "query",
    "fragment",
    "control",
    "length",
    "host",
    "port",
  ])
  export type ErrorCode = z.infer<typeof ErrorCode>

  export type Result = { readonly ok: true; readonly url: string } | { readonly ok: false; readonly error: ErrorCode }

  export class InvalidConsoleUrl extends Error {
    readonly code: ErrorCode

    constructor(code: ErrorCode) {
      super(`Console URL is not valid (${code})`)
      this.name = "InvalidConsoleUrl"
      this.code = code
    }
  }

  const ASCII_WHITESPACE_EDGES = /^[ \t\n\f\r]+|[ \t\n\f\r]+$/g
  const CONTROL_CHARACTER = /[\u0000-\u001f\u007f-\u009f]/
  const ALLOWED_PROTOCOLS = new Set(["http:", "https:"])
  const DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/

  function failure(error: ErrorCode): Result {
    return { ok: false, error }
  }

  function codePoints(value: string): number {
    return [...value].length
  }

  function parse(value: string): URL | null {
    try {
      return new URL(value)
    } catch {
      return null
    }
  }

  function rawAuthorityHasUserinfo(input: string): boolean {
    const afterScheme = input.slice(input.indexOf(":") + 1).replace(/^[/\\]+/, "")
    const end = afterScheme.search(/[/\\?#]/)
    return (end === -1 ? afterScheme : afterScheme.slice(0, end)).includes("@")
  }

  function validHostname(hostname: string): boolean {
    if (hostname.startsWith("[")) return true
    if (hostname.length > MAX_HOST_LENGTH) return false
    return hostname.split(".").every((label) => label.length <= MAX_LABEL_LENGTH && DNS_LABEL.test(label))
  }

  export function canonicalise(input: string): Result {
    const trimmed = input.replace(ASCII_WHITESPACE_EDGES, "")
    if (CONTROL_CHARACTER.test(trimmed)) return failure("control")
    if (codePoints(trimmed) > MAX_LENGTH) return failure("length")
    const url = parse(trimmed)
    if (!url) return failure("invalid")
    if (!ALLOWED_PROTOCOLS.has(url.protocol)) return failure("scheme")
    if (url.hostname === "") return failure("invalid")
    if (rawAuthorityHasUserinfo(trimmed) || url.username !== "" || url.password !== "") return failure("userinfo")
    if (url.hash !== "" || url.href.includes("#")) return failure("fragment")
    if (url.search !== "" || url.href.includes("?")) return failure("query")
    if (url.port === "0") return failure("port")
    if (!validHostname(url.hostname)) return failure("host")
    const canonical = `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, "")}`
    if (codePoints(canonical) > MAX_LENGTH) return failure("length")
    return { ok: true, url: canonical }
  }

  export function normalise(input: string): string {
    const result = canonicalise(input)
    if (!result.ok) throw new InvalidConsoleUrl(result.error)
    return result.url
  }

  export type Identity = { readonly canonical: string }

  export function identify(input: string): Identity {
    return { canonical: normalise(input) }
  }

  export function tryIdentify(input: string): Identity | null {
    const result = canonicalise(input)
    return result.ok ? { canonical: result.url } : null
  }

  export function isCanonical(input: string): boolean {
    const result = canonicalise(input)
    return result.ok && result.url === input
  }

  export const Canonical = z.string().refine(isCanonical, { message: "Console URL must be in canonical form" })

  export const Input = z.string().transform((value, ctx) => {
    const result = canonicalise(value)
    if (result.ok) return result.url
    ctx.addIssue({ code: "custom", message: `Console URL is not valid (${result.error})` })
    return z.NEVER
  })
}
