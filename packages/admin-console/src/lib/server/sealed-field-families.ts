import { z } from "zod"
import type { SealedFieldFamilies } from "@vindcom/platform-core/enterprise-contracts/sealed-field-families"

export const CommunitySealedFieldFamily = z.enum([
  "llm_config.provider_config",
  "mcp_server.secrets",
  "mcp_server.headers",
  "mcp_server.tenant_credential",
  "declarative_plugin.secrets",
  "mail_settings.password",
  "network_proxy_settings.credentials",
  "integration_access_key.rotation_receipt_token",
  "mcp_oauth_client.client_secret",
  "mcp_oauth_client.registration_access_token",
  "mcp_tool_call_capture.payload",
  "config_signing_key.private_key",
  "console_assertion_key.private_key",
  "tenant.tenant_api_key",
  "tenant.license_key",
  "tenant.activation_registration_token",
  "enrollment_token.enrollment_key",
  "session_export.title",
  "session_export.content",
  "audit_fingerprint_key.key",
])
export type CommunitySealedFieldFamily = z.infer<typeof CommunitySealedFieldFamily>

export const EnterpriseSealedFieldFamily = z.enum(["canary_token.token", "canary_setting.webhook_secret"])
export type EnterpriseSealedFieldFamily = z.infer<typeof EnterpriseSealedFieldFamily>

export const SealedFieldFamily = z.enum([...CommunitySealedFieldFamily.options, ...EnterpriseSealedFieldFamily.options])
export type SealedFieldFamily = z.infer<typeof SealedFieldFamily>

const ENVELOPE_BY_FAMILY: Readonly<Record<SealedFieldFamily, SealedFieldFamilies.Envelope>> = {
  "llm_config.provider_config": "ek1",
  "mcp_server.secrets": "ek1",
  "mcp_server.headers": "ek1",
  "mcp_server.tenant_credential": "ek1",
  "declarative_plugin.secrets": "ek1",
  "mail_settings.password": "ek1",
  "network_proxy_settings.credentials": "ek1",
  "integration_access_key.rotation_receipt_token": "ek1",
  "mcp_oauth_client.client_secret": "ek1",
  "mcp_oauth_client.registration_access_token": "ek1",
  "mcp_tool_call_capture.payload": "ek1",
  "config_signing_key.private_key": "ek2",
  "console_assertion_key.private_key": "ek2",
  "tenant.tenant_api_key": "ek2",
  "tenant.license_key": "ek2",
  "tenant.activation_registration_token": "ek2",
  "enrollment_token.enrollment_key": "ek2",
  "session_export.title": "ek2",
  "session_export.content": "ek2",
  "audit_fingerprint_key.key": "ek2",
  "canary_token.token": "ek1",
  "canary_setting.webhook_secret": "ek1",
}

export class UnregisteredSealedFieldFamilyError extends Error {
  constructor() {
    super("Sealed field family is not registered with tenant data key rotation")
    this.name = "UnregisteredSealedFieldFamilyError"
  }
}

export function registeredSealedFieldFamily(family: string): SealedFieldFamily {
  const parsed = SealedFieldFamily.safeParse(family)
  if (!parsed.success) throw new UnregisteredSealedFieldFamilyError()
  return parsed.data
}

export function sealedFieldEnvelope(family: SealedFieldFamily): SealedFieldFamilies.Envelope {
  return ENVELOPE_BY_FAMILY[family]
}

export function isEnterpriseSealedFieldFamily(family: string): family is EnterpriseSealedFieldFamily {
  return EnterpriseSealedFieldFamily.safeParse(family).success
}
