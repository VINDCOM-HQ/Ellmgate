import type { ClaimMapping, IdpType } from "./types"

export namespace ClaimExtractors {
  const PRESETS: Record<IdpType, ClaimMapping> = {
    entra: {
      userId: "oid",
      email: "email",
      emailFallback: "preferred_username",
      displayName: "name",
      groups: "groups",
      tenantId: "tid",
    },
    okta: {
      userId: "sub",
      email: "email",
      displayName: "name",
      groups: "groups",
    },
    auth0: {
      userId: "sub",
      email: "email",
      displayName: "name",
    },
    keycloak: {
      userId: "sub",
      email: "email",
      displayName: "name",
      groups: "groups",
    },
    google: {
      userId: "sub",
      email: "email",
      displayName: "name",
    },
    oidc: {
      userId: "sub",
      email: "email",
      displayName: "name",
    },
  }

  export function getPreset(idpType: IdpType): ClaimMapping {
    return PRESETS[idpType]
  }

  export function mergeWithOverrides(idpType: IdpType, overrides: Partial<ClaimMapping>): ClaimMapping {
    const preset = PRESETS[idpType]
    return {
      ...preset,
      ...Object.fromEntries(Object.entries(overrides).filter(([, v]) => v !== undefined)),
    } as ClaimMapping
  }

  export function hasEntraGroupOverage(rawClaims: Record<string, unknown>): boolean {
    const claimNames = rawClaims._claim_names as Record<string, string> | undefined
    return !!claimNames?.groups
  }
}
