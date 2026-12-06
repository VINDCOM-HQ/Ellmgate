import { z } from "zod"
import { OAUTH_NO_STORE, oauthErrorResponse } from "./oauth-error-response"
import { isAllowedSpaOAuthRedirectUri, spaOAuthAllowedOrigins } from "./oauth-spa-redirect-allowlist"
import type { OidcSpaTokenResult } from "@vindcom/platform-core/enterprise-contracts/oidc-login"

export namespace WebuiTokenProxy {
  export const PATH = "/api/oidc/webui/token"

  const CodeGrant = z.strictObject({
    grant_type: z.literal("authorization_code"),
    code: z.string().min(1).max(4096),
    code_verifier: z.string().min(43).max(128),
    redirect_uri: z.string().max(2048).refine(isAllowedSpaOAuthRedirectUri),
  })

  const RefreshGrant = z.strictObject({
    grant_type: z.literal("refresh_token"),
    refresh_token: z.string().min(1).max(8192),
  })

  export const Grant = z.discriminatedUnion("grant_type", [CodeGrant, RefreshGrant])
  export type Grant = z.infer<typeof Grant>

  const Issued = z.object({
    access_token: z.string().min(1),
    token_type: z.string().min(1).default("Bearer"),
    expires_in: z.number().int().positive().optional(),
    id_token: z.string().min(1).optional(),
    refresh_token: z.string().min(1).optional(),
    scope: z.string().optional(),
  })

  export function originAllowed(request: Request): boolean {
    const origin = request.headers.get("Origin")
    return origin !== null && spaOAuthAllowedOrigins().has(origin)
  }

  export type Parsed = { readonly grant: Grant } | { readonly error: string }

  export async function parse(request: Request): Promise<Parsed> {
    const form = await request.formData().catch(() => null)
    if (!form) return { error: "invalid_request" }
    const fields = Object.fromEntries([...form.entries()].filter((entry) => typeof entry[1] === "string"))
    const grantType = fields.grant_type
    if (grantType !== "authorization_code" && grantType !== "refresh_token") {
      return { error: typeof grantType === "string" && grantType ? "unsupported_grant_type" : "invalid_request" }
    }
    const parsed = Grant.safeParse(fields)
    return parsed.success ? { grant: parsed.data } : { error: "invalid_request" }
  }

  export function issued(result: OidcSpaTokenResult): Response {
    const parsed = Issued.safeParse(result)
    if (!parsed.success) return oauthErrorResponse("server_error", 502)
    return Response.json(parsed.data, { headers: OAUTH_NO_STORE })
  }
}
