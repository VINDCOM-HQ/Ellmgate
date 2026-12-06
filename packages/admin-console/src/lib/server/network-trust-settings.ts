import { eq, sql } from "drizzle-orm"
import { withTenantDbTransaction } from "#db"
import { networkProxySettingsTable, tenantTable } from "#schema"
import { TrustedCa } from "@vindcom/platform-core/schemas/trusted-ca"
import { TrustedCaInspect } from "@vindcom/platform-core/security/trusted-ca-inspect"
import { requireUsableAuthorities } from "#lib/server/trusted-ca-rejection.ts"

type TenantExecutor = Parameters<Parameters<typeof withTenantDbTransaction>[1]>[0]
type SettingsRow = typeof networkProxySettingsTable.$inferSelect

export type SavedTrust = {
  readonly before: readonly string[]
  readonly after: TrustedCa.Settings
}

function storedPems(value: unknown): string[] {
  const parsed = TrustedCa.PemList.safeParse(value)
  return parsed.success ? parsed.data : []
}

export function trustFromRow(row: SettingsRow | undefined, now: Date = new Date()): TrustedCa.Settings {
  const pems = row ? storedPems(row.trustedCaCertificates) : []
  return {
    certificates: pems.map((pem) => ({
      pem,
      summary: TrustedCaInspect.describe(pem),
      usable: TrustedCaInspect.evaluate(pem, now).ok,
    })),
    updatedAt: row ? row.updatedAt.toISOString() : null,
  }
}

function fingerprints(settings: TrustedCa.Settings): string[] {
  return settings.certificates.map((certificate) => certificate.summary?.fingerprintSha256 ?? "unreadable")
}

async function selectRow(tx: TenantExecutor, tenantId: string): Promise<SettingsRow | undefined> {
  const [row] = await tx
    .select()
    .from(networkProxySettingsTable)
    .where(eq(networkProxySettingsTable.tenantId, tenantId))
    .limit(1)
  return row
}

export async function loadTrustedCertificates(tenantId: string): Promise<TrustedCa.Settings> {
  return trustFromRow(await withTenantDbTransaction(tenantId, (tx) => selectRow(tx, tenantId)))
}

export async function saveTrustedCertificates(
  tenantId: string,
  update: TrustedCa.Update,
  updatedBy: string | null,
): Promise<SavedTrust> {
  const pems = requireUsableAuthorities(update.certificates)
  return withTenantDbTransaction(tenantId, async (tx) => {
    const existing = await selectRow(tx, tenantId)
    await tx
      .insert(networkProxySettingsTable)
      .values({ tenantId, trustedCaCertificates: pems, updatedBy })
      .onConflictDoUpdate({
        target: networkProxySettingsTable.tenantId,
        set: { trustedCaCertificates: pems, updatedBy, updatedAt: new Date() },
      })
    await tx
      .update(tenantTable)
      .set({ updatedAt: sql`now()` })
      .where(eq(tenantTable.id, tenantId))
    const saved = await selectRow(tx, tenantId)
    if (!saved) throw new Error("Trusted certificate authorities were not saved")
    return { before: fingerprints(trustFromRow(existing)), after: trustFromRow(saved) }
  })
}

export async function loadAgentTrustedCertificates(tenantId: string): Promise<string[] | undefined> {
  const row = await withTenantDbTransaction(tenantId, (tx) => selectRow(tx, tenantId))
  const pems = row ? storedPems(row.trustedCaCertificates) : []
  return pems.length > 0 ? pems : undefined
}
