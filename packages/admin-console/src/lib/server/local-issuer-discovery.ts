import { AuthorizationChallenge } from "@vindcom/platform-core/auth/authorization-challenge"
import { LocalTokens } from "./local-issuer-tokens"

export namespace LocalIssuerDiscovery {
  export const OPENID_CONFIGURATION = "/.well-known/openid-configuration"
  export const AUTHORIZATION_SERVER = "/.well-known/oauth-authorization-server"
  export const AUTHORIZATION_CHALLENGE_PATH = AuthorizationChallenge.PATH
  export const TOKEN_PATH = "/api/oidc/token"
  export const JWKS_PATH = "/api/oidc/jwks"
  export const REVOCATION_PATH = "/api/oidc/revoke"
  export const CACHE_CONTROL = "public, max-age=300"

  function trimmed(issuer: string): string {
    return issuer.replace(/\/+$/, "")
  }

  export function issuerPath(issuer: string): string {
    return new URL(trimmed(issuer)).pathname.replace(/\/+$/, "")
  }

  export function servesIssuerPath(issuer: string, requestedPath: string): boolean {
    const requested = requestedPath.length === 0 ? "" : `/${requestedPath.replace(/^\/+|\/+$/g, "")}`
    return requested === issuerPath(issuer)
  }

  export function document(issuer: string) {
    const base = trimmed(issuer)
    return {
      issuer: base,
      authorization_challenge_endpoint: `${base}${AUTHORIZATION_CHALLENGE_PATH}`,
      token_endpoint: `${base}${TOKEN_PATH}`,
      jwks_uri: `${base}${JWKS_PATH}`,
      revocation_endpoint: `${base}${REVOCATION_PATH}`,
      revocation_endpoint_auth_methods_supported: ["none"],
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      token_endpoint_auth_methods_supported: ["none"],
      subject_types_supported: ["public"],
      id_token_signing_alg_values_supported: ["RS256"],
      code_challenge_methods_supported: ["S256"],
      scopes_supported: [...LocalTokens.SCOPES],
      claims_supported: ["iss", "sub", "aud", "exp", "iat", "auth_time", "email", "groups", "tid"],
    }
  }
}
