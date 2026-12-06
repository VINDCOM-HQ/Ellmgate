export namespace SessionAssurance {
  export type Level = "idp_auth_time" | "engine_tracked" | "unknown"
  export type Guidance = { readonly text: string; readonly link: string }

  const GUIDANCE: Record<string, Guidance> = {
    entra: {
      text: "Microsoft Entra ID adds auth_time to ID tokens only as an optional claim. In the agent app registration open Token configuration, choose Add optional claim, select the ID token and add auth_time.",
      link: "https://learn.microsoft.com/en-us/entra/identity-platform/optional-claims-reference",
    },
    google: {
      text: "Google Workspace sign-in is used as is. If your ID tokens carry no auth_time, agent sessions are tracked by the engine from each interactive sign-in.",
      link: "https://developers.google.com/identity/openid-connect/openid-connect",
    },
    okta: {
      text: "Okta ID tokens carry auth_time. If it is missing, check that agents request the openid scope from the Okta authorization server.",
      link: "https://developer.okta.com/docs/reference/api/oidc/",
    },
    auth0: {
      text: "Auth0 adds auth_time when the client sends max_age, which Ellmgate clients do. If it is missing, check that the application uses OIDC-conformant settings.",
      link: "https://auth0.com/docs/secure/tokens/id-tokens/id-token-structure",
    },
    keycloak: {
      text: "Keycloak ID tokens carry auth_time. If it is missing, check the client scopes and protocol mappers of the agent client.",
      link: "https://www.keycloak.org/docs/latest/server_admin/",
    },
    oidc: {
      text: "OpenID Connect providers must include auth_time when the client sends max_age, as Ellmgate clients do. If it is missing, enable the auth_time claim for the agent client.",
      link: "https://openid.net/specs/openid-connect-core-1_0.html#IDToken",
    },
    local: {
      text: "Console-issued tokens always carry auth_time; nothing to configure.",
      link: "https://openid.net/specs/openid-connect-core-1_0.html#IDToken",
    },
  }

  export function fromIdToken(token: string | null | undefined): Level {
    const payload = token?.split(".")[1]
    if (!payload) return "unknown"
    try {
      const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Record<string, unknown>
      const authTime = claims.auth_time
      return typeof authTime === "number" && Number.isSafeInteger(authTime) && authTime > 0
        ? "idp_auth_time"
        : "engine_tracked"
    } catch {
      return "unknown"
    }
  }

  export function guidance(provider: string): Guidance {
    return GUIDANCE[provider] ?? GUIDANCE.oidc
  }
}
