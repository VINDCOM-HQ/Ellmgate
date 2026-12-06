import z from "zod"

export namespace AuthMode {
  export const Mode = z.enum(["oidc", "local"])
  export type Mode = z.infer<typeof Mode>

  export const Edition = z.enum(["community", "enterprise"])
  export type Edition = z.infer<typeof Edition>

  export const Signal = z.object({
    mode: Mode,
    edition: Edition,
    localLoginEnabled: z.boolean(),
    issuer: z.string().url().nullable(),
    oidcProvider: z.string().nullable().default(null),
    oidcClientId: z.string().nullable().default(null),
    oidcDiscoveryUrl: z.string().nullable().default(null),
    oidcScopes: z.string().nullable().default(null),
  })
  export type Signal = z.infer<typeof Signal>

  function isLoopback(hostname: string): boolean {
    const host = hostname.replace(/^\[|\]$/g, "").toLowerCase()
    return host === "localhost" || host === "::1" || /^127(?:\.\d{1,3}){3}$/.test(host)
  }

  export function isSecureUrl(raw: string, allowLoopbackHttp: boolean): boolean {
    try {
      const url = new URL(raw)
      if (url.username !== "" || url.password !== "" || url.hostname === "") return false
      if (url.protocol === "https:") return true
      return url.protocol === "http:" && allowLoopbackHttp && isLoopback(url.hostname)
    } catch {
      return false
    }
  }

  export const OPENID_CONFIGURATION = "/.well-known/openid-configuration"
}
