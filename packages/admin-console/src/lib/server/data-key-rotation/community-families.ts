import type { PgColumn } from "drizzle-orm/pg-core"
import {
  auditFingerprintKeyTable,
  configSigningKeyTable,
  consoleAssertionKeyTable,
  declarativePluginTable,
  enrollmentTokenTable,
  integrationAccessKeyTable,
  llmConfigTable,
  mailSettingsTable,
  mcpOauthClientTable,
  mcpServerTable,
  mcpToolCallCaptureTable,
  networkProxySettingsTable,
  sessionExportTable,
  tenantTable,
} from "#schema"
import { auditFingerprintKeyAad } from "#lib/server/audit-fingerprint-keys.ts"
import { privateKeyAad } from "#lib/server/config-signing-keys.ts"
import { ConsoleAssertionKeys } from "#lib/server/console-assertion-keys.ts"
import { sealAad } from "#lib/server/session-export/crypto.ts"
import { tenantCredentialAad, type TenantCredentialField } from "#lib/server/tenant-credential-seal.ts"
import type { CommunitySealedFieldFamily } from "#lib/server/sealed-field-families.ts"
import { describeFamily, requiredContext, type SealedFieldFamilyDescriptor } from "./descriptor"

function tenantCredential(
  family: CommunitySealedFieldFamily,
  field: TenantCredentialField,
  sealed: PgColumn,
): SealedFieldFamilyDescriptor {
  return describeFamily(family, { table: tenantTable, id: tenantTable.id, tenant: tenantTable.id, sealed }, (row) =>
    tenantCredentialAad({ tenantId: requiredContext(row, "id"), field }),
  )
}

function sessionExport(
  family: CommunitySealedFieldFamily,
  field: "title" | "content",
  sealed: PgColumn,
): SealedFieldFamilyDescriptor {
  const t = sessionExportTable
  return describeFamily(
    family,
    { table: t, id: t.id, tenant: t.tenantId, sealed, context: [t.ownerUserId, t.formatVersion, t.contentSha256] },
    (row) =>
      sealAad(
        {
          tenantId: requiredContext(row, "tenant_id"),
          exportId: requiredContext(row, "id"),
          ownerUserId: requiredContext(row, "owner_user_id"),
          formatVersion: Number(requiredContext(row, "format_version")),
          contentSha256: row.content_sha256 ?? null,
        },
        field,
      ),
  )
}

export const COMMUNITY_SEALED_FIELD_FAMILIES: readonly SealedFieldFamilyDescriptor[] = [
  describeFamily(
    "llm_config.provider_config",
    {
      table: llmConfigTable,
      id: llmConfigTable.id,
      tenant: llmConfigTable.tenantId,
      sealed: llmConfigTable.providerConfigEnc,
    },
    null,
  ),
  describeFamily(
    "mcp_server.secrets",
    {
      table: mcpServerTable,
      id: mcpServerTable.id,
      tenant: mcpServerTable.tenantId,
      sealed: mcpServerTable.secretsEnc,
    },
    null,
  ),
  describeFamily(
    "mcp_server.headers",
    {
      table: mcpServerTable,
      id: mcpServerTable.id,
      tenant: mcpServerTable.tenantId,
      sealed: mcpServerTable.headersEnc,
    },
    null,
  ),
  describeFamily(
    "mcp_server.tenant_credential",
    {
      table: mcpServerTable,
      id: mcpServerTable.id,
      tenant: mcpServerTable.tenantId,
      sealed: mcpServerTable.tenantCredentialEnc,
    },
    null,
  ),
  describeFamily(
    "declarative_plugin.secrets",
    {
      table: declarativePluginTable,
      id: declarativePluginTable.id,
      tenant: declarativePluginTable.tenantId,
      sealed: declarativePluginTable.secretsEnc,
    },
    null,
  ),
  describeFamily(
    "mail_settings.password",
    {
      table: mailSettingsTable,
      id: mailSettingsTable.id,
      tenant: mailSettingsTable.tenantId,
      sealed: mailSettingsTable.passwordEnc,
    },
    null,
  ),
  describeFamily(
    "network_proxy_settings.credentials",
    {
      table: networkProxySettingsTable,
      id: networkProxySettingsTable.id,
      tenant: networkProxySettingsTable.tenantId,
      sealed: networkProxySettingsTable.credentialsEnc,
    },
    null,
  ),
  describeFamily(
    "integration_access_key.rotation_receipt_token",
    {
      table: integrationAccessKeyTable,
      id: integrationAccessKeyTable.id,
      tenant: integrationAccessKeyTable.tenantId,
      sealed: integrationAccessKeyTable.rotationReceiptTokenEnc,
    },
    null,
  ),
  describeFamily(
    "mcp_oauth_client.client_secret",
    {
      table: mcpOauthClientTable,
      id: mcpOauthClientTable.id,
      tenant: mcpOauthClientTable.tenantId,
      sealed: mcpOauthClientTable.clientSecretEnc,
    },
    null,
  ),
  describeFamily(
    "mcp_oauth_client.registration_access_token",
    {
      table: mcpOauthClientTable,
      id: mcpOauthClientTable.id,
      tenant: mcpOauthClientTable.tenantId,
      sealed: mcpOauthClientTable.registrationAccessTokenEnc,
    },
    null,
  ),
  describeFamily(
    "mcp_tool_call_capture.payload",
    {
      table: mcpToolCallCaptureTable,
      id: mcpToolCallCaptureTable.id,
      tenant: mcpToolCallCaptureTable.tenantId,
      sealed: mcpToolCallCaptureTable.payloadEnc,
    },
    null,
  ),
  describeFamily(
    "config_signing_key.private_key",
    {
      table: configSigningKeyTable,
      id: configSigningKeyTable.id,
      tenant: configSigningKeyTable.tenantId,
      sealed: configSigningKeyTable.privateKeyEnc,
      context: [configSigningKeyTable.kid],
    },
    (row) => privateKeyAad(requiredContext(row, "tenant_id"), requiredContext(row, "kid")),
  ),
  describeFamily(
    "console_assertion_key.private_key",
    {
      table: consoleAssertionKeyTable,
      id: consoleAssertionKeyTable.id,
      tenant: consoleAssertionKeyTable.tenantId,
      sealed: consoleAssertionKeyTable.privateKeyEnc,
      context: [consoleAssertionKeyTable.kid],
    },
    (row) => ConsoleAssertionKeys.aad(requiredContext(row, "tenant_id"), requiredContext(row, "kid")),
  ),
  tenantCredential("tenant.tenant_api_key", "tenant_api_key", tenantTable.tenantApiKeyEnc),
  tenantCredential("tenant.license_key", "license_key", tenantTable.licenseKeyEnc),
  tenantCredential(
    "tenant.activation_registration_token",
    "activation_registration_token",
    tenantTable.activationRegistrationTokenEnc,
  ),
  describeFamily(
    "enrollment_token.enrollment_key",
    {
      table: enrollmentTokenTable,
      id: enrollmentTokenTable.id,
      tenant: enrollmentTokenTable.tenantId,
      sealed: enrollmentTokenTable.enrollmentKeyEnc,
    },
    (row) =>
      tenantCredentialAad({
        tenantId: requiredContext(row, "tenant_id"),
        field: "enrollment_key",
        recordId: requiredContext(row, "id"),
      }),
  ),
  sessionExport("session_export.title", "title", sessionExportTable.titleEnc),
  sessionExport("session_export.content", "content", sessionExportTable.contentEnc),
  describeFamily(
    "audit_fingerprint_key.key",
    {
      table: auditFingerprintKeyTable,
      id: auditFingerprintKeyTable.id,
      tenant: auditFingerprintKeyTable.tenantId,
      sealed: auditFingerprintKeyTable.keyEnc,
      context: [auditFingerprintKeyTable.version],
    },
    (row) => auditFingerprintKeyAad(requiredContext(row, "tenant_id"), requiredContext(row, "version")),
  ),
]
