import { randomBytes, randomUUID } from "node:crypto"
import type postgres from "postgres"
import { EnrollmentProtocol } from "@vindcom/platform-core/enrollment/protocol"
import { testAuditSigningKeyEnc } from "../audit-signing-keys.test-support"

export type SeededTenant = {
  readonly tenantId: string
  readonly userId: string
  readonly ids: Readonly<Record<string, string>>
  readonly enrollmentKey: Uint8Array
}

export type OpenedFamilies = Readonly<Record<string, unknown>>

const CONTENT = '{"format":"ellmgate.session-export","version":2}'
const CONTENT_SHA = "c".repeat(64)

export async function insertTenantAndUser(
  sql: postgres.Sql,
  label: string,
): Promise<{ tenantId: string; userId: string }> {
  const tenantId = randomUUID()
  const userId = randomUUID()
  await sql`
    INSERT INTO "tenant" ("id", "name", "slug", "entra_directory_id", "idp_directory_id", "audit_signing_key_enc")
    VALUES (${tenantId}, ${label}, ${`${label}-${randomBytes(4).toString("hex")}`}, ${tenantId}, ${tenantId}, ${await testAuditSigningKeyEnc()})
  `
  await sql`
    INSERT INTO "user" ("id", "tenant_id", "entra_object_id", "idp_user_id", "email", "display_name")
    VALUES (${userId}, ${tenantId}, ${userId}, ${userId}, ${`${label}@example.test`}, 'Rotation owner')
  `
  return { tenantId, userId }
}

async function seal(
  family: Parameters<typeof import("../secret-fields").encryptTenantField>[2],
  value: Record<string, unknown>,
  tenantId: string,
) {
  const { encryptTenantField } = await import("../secret-fields")
  return encryptTenantField(value, tenantId, family)
}

export async function seedEveryCommunityFamily(
  sql: postgres.Sql,
  label: string,
  modelRows: number = 1,
): Promise<SeededTenant> {
  const { tenantId, userId } = await insertTenantAndUser(sql, label)
  const ids: Record<string, string> = {}
  for (let index = 0; index < modelRows; index++) {
    const [model] = await sql`
      INSERT INTO "llm_config" ("tenant_id", "provider_id", "model_id", "provider_config_enc")
      VALUES (${tenantId}, 'openai', ${`model-${index}`}, ${await seal("llm_config.provider_config", { apiKey: `model-secret-${index}` }, tenantId)})
      RETURNING "id"
    `
    ids[`llm_config.${index}`] = String(model?.id)
  }
  const [server] = await sql`
    INSERT INTO "mcp_server" ("tenant_id", "name", "slug", "credential_mode", "secrets_enc", "headers_enc", "tenant_credential_enc")
    VALUES (${tenantId}, 'rotation server', ${`rotation-${randomBytes(3).toString("hex")}`}, 'tenant_shared',
      ${await seal("mcp_server.secrets", { token: "mcp-secret" }, tenantId)},
      ${await seal("mcp_server.headers", { Authorization: "Bearer mcp-header" }, tenantId)},
      ${await seal("mcp_server.tenant_credential", { value: "mcp-tenant-credential" }, tenantId)})
    RETURNING "id"
  `
  ids.mcp_server = String(server?.id)
  const [plugin] = await sql`
    INSERT INTO "declarative_plugin" ("tenant_id", "name", "manifest", "secrets_enc")
    VALUES (${tenantId}, 'rotation-plugin', ${sql.json({ name: "rotation-plugin" })}, ${await seal("declarative_plugin.secrets", { token: "plugin-secret" }, tenantId)})
    RETURNING "id"
  `
  ids.declarative_plugin = String(plugin?.id)
  await sql`
    INSERT INTO "mail_settings" ("tenant_id", "username", "password_enc")
    VALUES (${tenantId}, 'mailer', ${await seal("mail_settings.password", { smtpPassword: "smtp-secret" }, tenantId)})
  `
  await sql`
    INSERT INTO "network_proxy_settings" ("tenant_id", "credentials_enc")
    VALUES (${tenantId}, ${await seal("network_proxy_settings.credentials", { username: "proxy", password: "proxy-secret" }, tenantId)})
  `
  const integrationKeyId = randomUUID()
  await sql`
    INSERT INTO "integration_access_key" ("id", "tenant_id", "acting_user_id", "token_hash", "label", "created_by", "rotation_receipt_token_enc")
    VALUES (${integrationKeyId}, ${tenantId}, ${userId}, ${randomBytes(32).toString("hex")}, 'rotation key', ${userId},
      ${await seal("integration_access_key.rotation_receipt_token", { token: "egk_receipt" }, tenantId)})
  `
  ids.integration_access_key = integrationKeyId
  await sql`
    INSERT INTO "mcp_oauth_client" ("tenant_id", "label", "issuer", "client_id", "redirect_uri", "registration_mode",
      "token_endpoint_auth_method", "client_secret_enc", "registration_client_uri", "registration_access_token_enc")
    VALUES (${tenantId}, 'rotation client', 'https://issuer.example.test', 'client-1', 'https://console.example.test/cb', 'dcr',
      'client_secret_post', ${await seal("mcp_oauth_client.client_secret", { clientSecret: "oauth-secret" }, tenantId)},
      'https://issuer.example.test/register/1',
      ${await seal("mcp_oauth_client.registration_access_token", { registrationAccessToken: "oauth-rat" }, tenantId)})
  `
  await sql`
    INSERT INTO "mcp_tool_call_capture" ("tenant_id", "mcp_server_id", "occurred_at", "retention_expires_at", "tool_name",
      "wire_name", "surface", "user_id", "outcome", "duration_ms", "payloads_withheld", "payload_enc")
    VALUES (${tenantId}, ${ids.mcp_server}, now(), now() + interval '1 day', 'find', 'lookup_find', 'engine', ${userId},
      'completed', 5, false, ${await seal("mcp_tool_call_capture.payload", { arguments: "capture-secret" }, tenantId)})
  `
  const configSigning = await import("../config-signing-keys")
  await configSigning.getOrCreateActiveKey(tenantId)
  const { ConsoleAssertionKeys } = await import("../console-assertion-keys")
  await ConsoleAssertionKeys.publish(tenantId)
  const fingerprintKeys = await import("../audit-fingerprint-keys")
  await fingerprintKeys.currentAuditFingerprintKey(tenantId)
  const credentials = await import("../tenant-credential-seal")
  await sql`
    UPDATE "tenant" SET
      "tenant_api_key_enc" = ${await credentials.sealTenantCredential("tenant-api-key", { tenantId, field: "tenant_api_key" })},
      "license_key_enc" = ${await credentials.sealTenantCredential("licence-key", { tenantId, field: "license_key" })},
      "activation_registration_token_enc" = ${await credentials.sealTenantCredential("registration-token", { tenantId, field: "activation_registration_token" })}
    WHERE "id" = ${tenantId}
  `
  const enrollmentKey = await EnrollmentProtocol.deriveEnrollmentKey(EnrollmentProtocol.generateSecret())
  const tokenId = randomUUID()
  const { sealEnrollmentKey } = await import("../enrollment/enrollment-key")
  await sql`
    INSERT INTO "enrollment_token" ("id", "tenant_id", "token_class", "enrollment_key_enc", "label", "max_activations",
      "hourly_cap", "expires_at", "created_by", "created_at")
    VALUES (${tokenId}, ${tenantId}, 'bulk', ${await sealEnrollmentKey(tenantId, tokenId, enrollmentKey)}, 'rotation', 10, 100,
      now() + interval '1 day', ${userId}, now())
  `
  ids.enrollment_token = tokenId
  const exportId = randomUUID()
  const { sealExport } = await import("../session-export/crypto")
  const sealed = await sealExport(
    { tenantId, exportId, ownerUserId: userId, formatVersion: 2, contentSha256: CONTENT_SHA },
    "A private title",
    CONTENT,
  )
  await sql`
    INSERT INTO "session_export" ("id", "tenant_id", "owner_user_id", "title_enc", "content_enc", "content_sha256", "format_version", "expires_at")
    VALUES (${exportId}, ${tenantId}, ${userId}, ${sealed.titleEnc}, ${sealed.contentEnc}, ${CONTENT_SHA}, 2, now() + interval '1 day')
  `
  ids.session_export = exportId
  return { tenantId, userId, ids, enrollmentKey }
}

async function value(sql: postgres.Sql, table: string, column: string, tenantId: string): Promise<string> {
  const rows =
    await sql`SELECT ${sql(column)} AS v FROM ${sql(table)} WHERE ${sql(table === "tenant" ? "id" : "tenant_id")} = ${tenantId} LIMIT 1`
  return String(rows[0]?.v)
}

export async function openEveryCommunityFamily(sql: postgres.Sql, seeded: SeededTenant): Promise<OpenedFamilies> {
  const { tenantId, userId } = seeded
  const { readTenantField } = await import("../secret-fields")
  const credentials = await import("../tenant-credential-seal")
  const { openEnrollmentKey } = await import("../enrollment/enrollment-key")
  const { openTitle, openContent } = await import("../session-export/crypto")
  const configSigning = await import("../config-signing-keys")
  configSigning.invalidateConfigSigningCache(tenantId)
  const material = await configSigning.loadSigningMaterial(tenantId)
  const { ConsoleAssertionKeys } = await import("../console-assertion-keys")
  ConsoleAssertionKeys.clearCache()
  const assertionKey = await ConsoleAssertionKeys.signingKey(tenantId)
  const fingerprintKeys = await import("../audit-fingerprint-keys")
  fingerprintKeys.forgetAuditFingerprintKeys()
  const read = async (family: Parameters<typeof readTenantField>[3], table: string, column: string) =>
    readTenantField<unknown>(await value(sql, table, column, tenantId), tenantId, null, family)
  const models =
    await sql`SELECT "model_id", "provider_config_enc" FROM "llm_config" WHERE "tenant_id" = ${tenantId} ORDER BY "model_id"`
  const context = {
    tenantId,
    exportId: seeded.ids.session_export ?? "",
    ownerUserId: userId,
    formatVersion: 2,
    contentSha256: CONTENT_SHA,
  }
  return {
    "llm_config.provider_config": await Promise.all(
      models.map((row) =>
        readTenantField<unknown>(String(row.provider_config_enc), tenantId, null, "llm_config.provider_config"),
      ),
    ),
    "mcp_server.secrets": await read("mcp_server.secrets", "mcp_server", "secrets_enc"),
    "mcp_server.headers": await read("mcp_server.headers", "mcp_server", "headers_enc"),
    "mcp_server.tenant_credential": await read("mcp_server.tenant_credential", "mcp_server", "tenant_credential_enc"),
    "declarative_plugin.secrets": await read("declarative_plugin.secrets", "declarative_plugin", "secrets_enc"),
    "mail_settings.password": await read("mail_settings.password", "mail_settings", "password_enc"),
    "network_proxy_settings.credentials": await read(
      "network_proxy_settings.credentials",
      "network_proxy_settings",
      "credentials_enc",
    ),
    "integration_access_key.rotation_receipt_token": await read(
      "integration_access_key.rotation_receipt_token",
      "integration_access_key",
      "rotation_receipt_token_enc",
    ),
    "mcp_oauth_client.client_secret": await read(
      "mcp_oauth_client.client_secret",
      "mcp_oauth_client",
      "client_secret_enc",
    ),
    "mcp_oauth_client.registration_access_token": await read(
      "mcp_oauth_client.registration_access_token",
      "mcp_oauth_client",
      "registration_access_token_enc",
    ),
    "mcp_tool_call_capture.payload": await read(
      "mcp_tool_call_capture.payload",
      "mcp_tool_call_capture",
      "payload_enc",
    ),
    "config_signing_key.private_key": material.kid,
    "console_assertion_key.private_key": assertionKey
      ? await ConsoleAssertionKeys.signJwt(assertionKey, { probe: "rotation" }, "console-assertion+jwt")
      : null,
    "tenant.tenant_api_key": await credentials.openTenantCredential(
      await value(sql, "tenant", "tenant_api_key_enc", tenantId),
      {
        tenantId,
        field: "tenant_api_key",
      },
    ),
    "tenant.license_key": await credentials.openTenantCredential(
      await value(sql, "tenant", "license_key_enc", tenantId),
      {
        tenantId,
        field: "license_key",
      },
    ),
    "tenant.activation_registration_token": await credentials.openTenantCredential(
      await value(sql, "tenant", "activation_registration_token_enc", tenantId),
      { tenantId, field: "activation_registration_token" },
    ),
    "enrollment_token.enrollment_key": Buffer.from(
      await openEnrollmentKey({
        id: seeded.ids.enrollment_token ?? "",
        tenantId,
        enrollmentKeyEnc: await value(sql, "enrollment_token", "enrollment_key_enc", tenantId),
      }),
    ).toString("hex"),
    "session_export.title": await openTitle(await value(sql, "session_export", "title_enc", tenantId), context),
    "session_export.content": await openContent(await value(sql, "session_export", "content_enc", tenantId), context),
    "audit_fingerprint_key.key": await fingerprintKeys.usernameAuditFingerprint(tenantId, "rotation-probe"),
  }
}
