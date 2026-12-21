import z from "zod"

export const IdpType = z.enum(["entra", "oidc", "okta", "auth0", "keycloak", "google"])
export type IdpType = z.infer<typeof IdpType>

export const DiscoveryDocument = z
  .object({
    issuer: z.string().url(),
    authorization_endpoint: z.string().url(),
    token_endpoint: z.string().url(),
    userinfo_endpoint: z.string().url().optional(),
    jwks_uri: z.string().url(),
    registration_endpoint: z.string().url().optional(),
    scopes_supported: z.array(z.string()).optional(),
    response_types_supported: z.array(z.string()).optional(),
    grant_types_supported: z.array(z.string()).optional(),
    subject_types_supported: z.array(z.string()).optional(),
    id_token_signing_alg_values_supported: z.array(z.string()).optional(),
    end_session_endpoint: z.string().url().optional(),
    device_authorization_endpoint: z.string().url().optional(),
    revocation_endpoint: z.string().url().optional(),
    introspection_endpoint: z.string().url().optional(),
    claims_parameter_supported: z.boolean().optional(),
    prompt_values_supported: z.array(z.string()).optional(),
  })
  .passthrough()
  .meta({ ref: "OidcDiscoveryDocument" })

export type DiscoveryDocument = z.infer<typeof DiscoveryDocument>

export const ClaimMapping = z
  .object({
    userId: z.string().default("sub"),
    email: z.string().default("email"),
    emailFallback: z.string().optional(),
    displayName: z.string().default("name"),
    groups: z.string().optional(),
    tenantId: z.string().optional(),
  })
  .meta({ ref: "OidcClaimMapping" })

export type ClaimMapping = z.infer<typeof ClaimMapping>

export interface NormalizedClaims {
  userId: string
  email: string
  displayName: string
  groups: string[]
  tenantDirectoryId: string
  hasGroupOverage: boolean
  groupsClaimComplete: boolean
  raw: Record<string, unknown>
}

export const ValidationConfig = z
  .object({
    issuer: z.string().url(),
    jwksUri: z.string().url(),
    clientId: z.string(),
    allowedAudiences: z.array(z.string()).optional(),
    clockSkewToleranceSecs: z.number().int().default(60),
    nowMs: z.number().int().nonnegative().optional(),
  })
  .meta({ ref: "OidcValidationConfig" })

export type ValidationConfig = z.infer<typeof ValidationConfig>

export const ProviderConfig = z
  .object({
    idpType: IdpType,
    discoveryUrl: z.string().url(),
    clientId: z.string(),
    clientSecret: z.string().optional(),
    scopes: z.array(z.string()).default(["openid", "profile", "email", "offline_access"]),
    claimMapping: ClaimMapping.default({ userId: "sub", email: "email", displayName: "name" }),
    tenantDirectoryId: z.string().optional(),
    additionalAudiences: z.array(z.string()).default([]),
  })
  .meta({ ref: "OidcProviderConfig" })

export type ProviderConfig = z.infer<typeof ProviderConfig>

export const TokenSet = z
  .object({
    accessToken: z.string(),
    refreshToken: z.string(),
    idToken: z.string().optional(),
    expiresAt: z.number(),
    scope: z.string().optional(),
  })
  .meta({ ref: "OidcTokenSet" })

export type TokenSet = z.infer<typeof TokenSet>
