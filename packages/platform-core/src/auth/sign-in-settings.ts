import z from "zod"
import { AuthMode } from "./auth-mode"

export namespace SignInSettings {
  export const SIGNATURE_TYPE = "sign_in_settings"
  export const SIGNATURE_PRINCIPAL = "sign-in"
  export const SIGNATURE_VERSION = "sign-in-settings-v1"
  export const ID_TOKEN_TYPE = "urn:ietf:params:oauth:token-type:id_token"
  export const MAX_DOCUMENT_BYTES = 16 * 1024

  export const Edition = z.enum(["community", "enterprise"])
  export const Provider = z.enum(["local", "entra", "google", "okta", "auth0", "keycloak", "oidc"])
  export type Provider = z.infer<typeof Provider>

  const ClientId = z.string().min(1).max(256)
  const Scope = z
    .string()
    .min(1)
    .max(256)
    .regex(/^[!-~]+$/)

  const Url = z.string().min(1).max(2048)

  export const TokenExchange = z.strictObject({
    tokenEndpoint: Url,
    subjectTokenType: z.literal(ID_TOKEN_TYPE),
  })
  export type TokenExchange = z.infer<typeof TokenExchange>

  export const Document = z.strictObject({
    consoleUrl: Url,
    edition: Edition,
    provider: Provider,
    issuer: Url,
    clientIds: z.strictObject({ desktop: ClientId, tui: ClientId, vscode: ClientId }),
    scopes: z.array(Scope).min(1).max(32),
    apiAudience: z.string().min(1).max(256),
    tokenExchange: TokenExchange.nullable(),
  })
  export type Document = z.infer<typeof Document>

  export type ParseOptions = { readonly allowLoopbackHttp: boolean }

  function cleanUrl(raw: string, allowLoopbackHttp: boolean): URL | null {
    if (!AuthMode.isSecureUrl(raw, allowLoopbackHttp)) return null
    const url = new URL(raw)
    return url.search || url.hash ? null : url
  }

  function consistent(document: Document, allowLoopbackHttp: boolean): boolean {
    const console = cleanUrl(document.consoleUrl, allowLoopbackHttp)
    const issuer = cleanUrl(document.issuer, allowLoopbackHttp)
    if (!console || !issuer) return false
    if (document.provider === "local" && issuer.origin !== console.origin) return false
    if (!document.tokenExchange) return true
    const endpoint = cleanUrl(document.tokenExchange.tokenEndpoint, allowLoopbackHttp)
    return endpoint !== null && endpoint.origin === console.origin
  }

  export function parse(raw: unknown, options: ParseOptions): Document | null {
    const parsed = Document.safeParse(raw)
    if (!parsed.success) return null
    return consistent(parsed.data, options.allowLoopbackHttp) ? parsed.data : null
  }

  export function discoveryUrl(document: Document): string {
    return `${document.issuer.replace(/\/+$/, "")}${AuthMode.OPENID_CONFIGURATION}`
  }
}
