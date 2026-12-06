import { resolveSsoDiscoveryUrl } from "./sso-discovery-url"

export namespace WebuiCsp {
  export type BuildEnv = Readonly<Record<string, string | undefined>>

  export const EXTRA_CONNECT_SRC = "ELLMGATE_WEBUI_CONNECT_SRC"

  export class InvalidOrigin extends Error {
    constructor(readonly setting: string) {
      super(`${setting} must be an https URL without credentials (http only for a loopback address)`)
      this.name = "WebuiCspInvalidOrigin"
    }
  }

  const DOCUMENT_DIRECTIVES = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
  ] as const

  const TRAILING_DIRECTIVES = ["object-src 'none'", "base-uri 'self'", "form-action 'self'"] as const

  const HEADER_ONLY_DIRECTIVES = ["frame-ancestors 'none'"] as const

  function value(env: BuildEnv, key: string): string {
    return (env[key] ?? "").trim()
  }

  function isLoopback(hostname: string): boolean {
    const host = hostname.replace(/^\[|\]$/g, "").toLowerCase()
    return host === "localhost" || host === "::1" || /^127(?:\.\d{1,3}){3}$/.test(host)
  }

  function parsed(raw: string): URL | null {
    try {
      return new URL(raw)
    } catch {
      return null
    }
  }

  function originOf(setting: string, raw: string): string {
    const url = parsed(raw)
    const credentialFree = url !== null && url.username === "" && url.password === "" && url.hostname !== ""
    const secure = url?.protocol === "https:" || (url?.protocol === "http:" && isLoopback(url.hostname))
    if (!url || !credentialFree || !secure) throw new InvalidOrigin(setting)
    return url.origin
  }

  function discoveryUrl(env: BuildEnv): string {
    const provider = value(env, "VITE_ELLMGATE_SSO_PROVIDER")
    if (!provider || !value(env, "VITE_ELLMGATE_SSO_CLIENT_ID")) return ""
    return resolveSsoDiscoveryUrl({
      provider,
      explicit: value(env, "VITE_ELLMGATE_SSO_DISCOVERY_URL"),
      tenantId: value(env, "VITE_ELLMGATE_SSO_TENANT_ID"),
      domain: value(env, "VITE_ELLMGATE_SSO_DOMAIN"),
    })
  }

  function configured(env: BuildEnv): readonly (readonly [string, string])[] {
    const extras = value(env, EXTRA_CONNECT_SRC)
      .split(/[\s,]+/)
      .filter(Boolean)
      .map((raw) => [EXTRA_CONNECT_SRC, raw] as const)
    const named = [
      ["VITE_ELLMGATE_GATEWAY_URL", value(env, "VITE_ELLMGATE_GATEWAY_URL")],
      ["VITE_ELLMGATE_ADMIN_CONSOLE_URL", value(env, "VITE_ELLMGATE_ADMIN_CONSOLE_URL")],
      ["VITE_ELLMGATE_SSO_DISCOVERY_URL", discoveryUrl(env)],
    ] as const
    return [...named, ...extras].filter(([, raw]) => raw.length > 0)
  }

  export function connectOrigins(env: BuildEnv): readonly string[] {
    return [...new Set(configured(env).map(([setting, raw]) => originOf(setting, raw)))]
  }

  export function policy(env: BuildEnv, placement: "header" | "meta"): string {
    const connect = ["connect-src 'self'", ...connectOrigins(env)].join(" ")
    const directives = [
      ...DOCUMENT_DIRECTIVES,
      connect,
      ...TRAILING_DIRECTIVES,
      ...(placement === "header" ? HEADER_ONLY_DIRECTIVES : []),
    ]
    return directives.join("; ")
  }

  const META_POLICY = /(<meta\s+http-equiv="Content-Security-Policy"\s+content=")[^"]*(")/

  export function withMetaPolicy(html: string, env: BuildEnv): string {
    if (!META_POLICY.test(html)) throw new Error("index.html has no Content-Security-Policy meta tag to replace")
    return html.replace(META_POLICY, (_match, open: string, close: string) => `${open}${policy(env, "meta")}${close}`)
  }
}
