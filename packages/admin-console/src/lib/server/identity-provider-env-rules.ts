import { normalizePrivateEnv } from "./env-normalize"

export const IDENTITY_ENV_VAR_NAMES = [
  "SSO_PROVIDER",
  "SSO_CLIENT_ID",
  "SSO_CLIENT_SECRET",
  "SSO_TENANT_ID",
  "SSO_DOMAIN",
  "SSO_DISCOVERY_URL",
  "SSO_SCOPES",
  "SSO_CLAIM_USER_ID",
  "SSO_CLAIM_EMAIL",
  "SSO_CLAIM_GROUPS",
  "SSO_ADDITIONAL_AUDIENCES",
  "SSO_AGENT_CLIENT_IDS",
] as const

export function applyIdentityProviderEnvRules(
  mergedNormalized: Record<string, string | undefined>,
  _fromDotenvFiles: Record<string, string | undefined>,
): Record<string, string | undefined> {
  return normalizePrivateEnv(mergedNormalized)
}
