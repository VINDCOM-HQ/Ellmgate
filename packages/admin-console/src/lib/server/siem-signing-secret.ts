import { eq } from "drizzle-orm"
import { db } from "#db"
import { securityConfigTable } from "#schema"
import { env } from "#runtime-env"
import { Encryption } from "@vindcom/platform-core/security/encryption"
import { generateStandardWebhookSecret } from "@vindcom/platform-core/security/standard-webhooks"
import { ApiError } from "@vindcom/platform-core/http/api-error"

export type SiemSigningSecretStatus = {
  readonly configured: boolean
  readonly rotatedAt: string | null
}

export type SiemSigningSecretRotation = {
  readonly signingSecret: string
  readonly rotatedAt: string
}

export type SiemExportDestination = {
  readonly webhookUrl: string
  readonly signingSecret: string
}

function bindingFor(tenantId: string): Uint8Array {
  return new TextEncoder().encode(`siem_export_signing_secret:${tenantId}`)
}

async function storedRow(tenantId: string) {
  const [row] = await db()
    .select({
      siemExportWebhookUrl: securityConfigTable.siemExportWebhookUrl,
      siemExportSigningSecretEnc: securityConfigTable.siemExportSigningSecretEnc,
      siemExportSigningSecretRotatedAt: securityConfigTable.siemExportSigningSecretRotatedAt,
    })
    .from(securityConfigTable)
    .where(eq(securityConfigTable.tenantId, tenantId))
    .limit(1)
  return row
}

function missingSecret(): ApiError {
  return new ApiError(409, "Generate a SIEM signing secret before exporting", "siem_signing_secret_missing")
}

async function openSealed(tenantId: string, sealed: string | null | undefined): Promise<string> {
  if (!sealed) throw missingSecret()
  return Encryption.decryptAad(sealed, env().ENCRYPTION_KEY, bindingFor(tenantId))
}

export async function rotateSiemSigningSecret(tenantId: string): Promise<SiemSigningSecretRotation> {
  const signingSecret = generateStandardWebhookSecret()
  const rotatedAt = new Date()
  const sealed = await Encryption.encryptAad(signingSecret, env().ENCRYPTION_KEY, bindingFor(tenantId))
  const stored = { siemExportSigningSecretEnc: sealed, siemExportSigningSecretRotatedAt: rotatedAt }
  await db()
    .insert(securityConfigTable)
    .values({ tenantId, ...stored })
    .onConflictDoUpdate({ target: securityConfigTable.tenantId, set: stored })
  return { signingSecret, rotatedAt: rotatedAt.toISOString() }
}

export async function siemSigningSecretStatus(tenantId: string): Promise<SiemSigningSecretStatus> {
  const row = await storedRow(tenantId)
  const rotatedAt = row?.siemExportSigningSecretEnc ? row.siemExportSigningSecretRotatedAt : null
  return { configured: Boolean(row?.siemExportSigningSecretEnc), rotatedAt: rotatedAt ? rotatedAt.toISOString() : null }
}

export async function openSiemSigningSecret(tenantId: string): Promise<string> {
  return openSealed(tenantId, (await storedRow(tenantId))?.siemExportSigningSecretEnc)
}

export async function siemExportDestination(tenantId: string): Promise<SiemExportDestination> {
  const row = await storedRow(tenantId)
  if (!row?.siemExportWebhookUrl) {
    throw new ApiError(409, "Configure a SIEM webhook URL before exporting", "siem_destination_missing")
  }
  return {
    webhookUrl: row.siemExportWebhookUrl,
    signingSecret: await openSealed(tenantId, row.siemExportSigningSecretEnc),
  }
}
