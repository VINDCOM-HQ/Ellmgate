export type IdentityProviderForm = {
  provider: string
  adminClientId: string
  adminClientSecret: string
  agentClientIds: string
  webuiClientId: string
  webuiClientSecret: string
  additionalAudiences: string
  tenantDirectoryId: string
  domain: string
  discoveryUrl: string
  scopes: string
  claimUserId: string
  claimEmail: string
  claimGroups: string
  enabled: boolean
}

export const EMPTY_IDENTITY_PROVIDER_FORM: Readonly<IdentityProviderForm> = {
  provider: "entra",
  adminClientId: "",
  adminClientSecret: "",
  agentClientIds: "",
  webuiClientId: "",
  webuiClientSecret: "",
  additionalAudiences: "",
  tenantDirectoryId: "",
  domain: "",
  discoveryUrl: "",
  scopes: "",
  claimUserId: "",
  claimEmail: "",
  claimGroups: "",
  enabled: false,
}

export function listToLines(values: readonly string[]): string {
  return values.join("\n")
}

export function linesToList(text: string): string[] {
  return text
    .split(/[\n,]/)
    .map((value) => value.trim())
    .filter((value) => value.length > 0)
}

export function identityProviderSaveBody(
  form: Readonly<IdentityProviderForm>,
  overrides: { readonly enabled?: boolean } = {},
): Record<string, unknown> {
  return {
    provider: form.provider,
    adminClientId: form.adminClientId.trim(),
    agentClientIds: linesToList(form.agentClientIds),
    webuiClientId: form.webuiClientId.trim(),
    additionalAudiences: linesToList(form.additionalAudiences),
    tenantDirectoryId: form.tenantDirectoryId.trim(),
    domain: form.domain.trim(),
    discoveryUrl: form.discoveryUrl.trim(),
    scopes: form.scopes.trim(),
    claimUserId: form.claimUserId.trim(),
    claimEmail: form.claimEmail.trim(),
    claimGroups: form.claimGroups.trim(),
    enabled: overrides.enabled ?? form.enabled,
    ...(form.adminClientSecret.length > 0 ? { adminClientSecret: form.adminClientSecret } : {}),
    ...(form.webuiClientSecret.length > 0 ? { webuiClientSecret: form.webuiClientSecret } : {}),
  }
}

export function identityProviderPatchBody(
  form: Readonly<IdentityProviderForm>,
  stepUpPassword: string,
): Record<string, unknown> {
  return {
    ...identityProviderSaveBody(form),
    ...(stepUpPassword.length > 0 ? { password: stepUpPassword } : {}),
  }
}

export function identityProviderConnectionTestBody(form: Readonly<IdentityProviderForm>): Record<string, unknown> {
  return {
    provider: form.provider,
    adminClientId: form.adminClientId.trim(),
    tenantDirectoryId: form.tenantDirectoryId.trim(),
    domain: form.domain.trim(),
    discoveryUrl: form.discoveryUrl.trim(),
    scopes: form.scopes.trim(),
  }
}
