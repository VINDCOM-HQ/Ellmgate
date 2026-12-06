import { IdentityProviderStore } from "./identity-provider-store"
import type { License } from "@vindcom/platform-core/schemas/license"

export type AuthMode = "oidc" | "local"

export function ssoEnvConfigured(): boolean {
  return IdentityProviderStore.isConfigured()
}

export function resolveAuthMode(): AuthMode {
  return IdentityProviderStore.isConfigured() ? "oidc" : "local"
}

export function localAuthAllowedForTier(_tier: License.Tier): boolean {
  return true
}

export function assertLocalAuthAllowed(_tier: License.Tier): void {}
