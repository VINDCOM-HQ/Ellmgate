import { and, desc, eq, sql } from "drizzle-orm"
import { z } from "zod"
import { withTenantDbTransaction } from "#db"
import { auditFingerprintKeyTable, tenantTable } from "#schema"
import { env } from "#runtime-env"
import { Encryption } from "@vindcom/platform-core/security/encryption"
import { AuditFingerprint } from "@vindcom/platform-core/security/audit-fingerprint"
import { isEnvelopeV2 } from "#lib/server/envelope.ts"
import type { SealedFieldFamily } from "#lib/server/sealed-field-families.ts"
import { encodeSealedFieldAad } from "#lib/server/sealed-fields.ts"
import { openTenantValue, sealTenantValue } from "#lib/server/tenant-seal.ts"
import { logger } from "#lib/server/server-logger.ts"

type TenantExecutor = Parameters<Parameters<typeof withTenantDbTransaction>[1]>[0]
type KeyRow = Pick<typeof auditFingerprintKeyTable.$inferSelect, "version" | "keyEnc">

export type AuditFingerprintKeyVersion = { readonly version: number; readonly createdAt: string }

export const AUDIT_FINGERPRINT_KEY_FAMILY: SealedFieldFamily = "audit_fingerprint_key.key"

const CACHE_TTL_MS = 60_000
const FIRST_VERSION = 1
const AAD_PURPOSE = "audit-fingerprint-key"
const SealedSecret = z.strictObject({ key: AuditFingerprint.WireKey.shape.key })

type CachedKeys = { readonly tenantId: string; readonly keys: readonly AuditFingerprint.Key[]; readonly at: number }

let cached: CachedKeys | undefined

export function auditFingerprintKeyAad(tenantId: string, version: number | string): Uint8Array {
  return encodeSealedFieldAad({ tenant: tenantId, purpose: AAD_PURPOSE, version: String(version) })
}

function legacyAdditionalData(tenantId: string, version: number): Uint8Array {
  return new TextEncoder().encode(`ellmgate-audit-fingerprint-key-v1\n${tenantId}\n${version}`)
}

async function sealSecret(tenantId: string, version: number, material: Uint8Array): Promise<string> {
  const key = Buffer.from(material).toString("base64url")
  return sealTenantValue(
    AUDIT_FINGERPRINT_KEY_FAMILY,
    tenantId,
    { key },
    { aad: auditFingerprintKeyAad(tenantId, version) },
  )
}

function keyOf(version: number, encoded: string): AuditFingerprint.Key {
  return AuditFingerprint.keyFromWire({ scheme: AuditFingerprint.WIRE_SCHEME, version, key: encoded })
}

async function openSealed(tenantId: string, row: KeyRow): Promise<AuditFingerprint.Key> {
  const opened = await openTenantValue<unknown>(AUDIT_FINGERPRINT_KEY_FAMILY, tenantId, row.keyEnc, {
    aad: auditFingerprintKeyAad(tenantId, row.version),
  })
  return keyOf(row.version, SealedSecret.parse(opened).key)
}

async function openLegacy(tenantId: string, row: KeyRow): Promise<AuditFingerprint.Key> {
  const encoded = await Encryption.decryptAad(
    row.keyEnc,
    env().ENCRYPTION_KEY,
    legacyAdditionalData(tenantId, row.version),
  )
  return keyOf(row.version, SealedSecret.parse({ key: encoded }).key)
}

async function resealLegacy(tenantId: string, row: KeyRow, key: AuditFingerprint.Key): Promise<void> {
  const keyEnc = await sealSecret(tenantId, row.version, key.material)
  await withTenantDbTransaction(tenantId, (tx) =>
    tx
      .update(auditFingerprintKeyTable)
      .set({ keyEnc })
      .where(
        and(
          eq(auditFingerprintKeyTable.tenantId, tenantId),
          eq(auditFingerprintKeyTable.version, row.version),
          eq(auditFingerprintKeyTable.keyEnc, row.keyEnc),
        ),
      ),
  )
}

async function openRow(tenantId: string, row: KeyRow): Promise<AuditFingerprint.Key> {
  if (isEnvelopeV2(row.keyEnc)) return openSealed(tenantId, row)
  const key = await openLegacy(tenantId, row)
  await resealLegacy(tenantId, row, key)
  return key
}

async function selectRows(tx: TenantExecutor, tenantId: string): Promise<KeyRow[]> {
  return tx
    .select({ version: auditFingerprintKeyTable.version, keyEnc: auditFingerprintKeyTable.keyEnc })
    .from(auditFingerprintKeyTable)
    .where(eq(auditFingerprintKeyTable.tenantId, tenantId))
    .orderBy(desc(auditFingerprintKeyTable.version))
}

async function lockTenant(tx: TenantExecutor, tenantId: string): Promise<void> {
  const [tenant] = await tx
    .select({ id: tenantTable.id })
    .from(tenantTable)
    .where(eq(tenantTable.id, tenantId))
    .for("update")
  if (!tenant) throw new Error("The deployment tenant does not exist")
}

async function insertVersion(
  tx: TenantExecutor,
  tenantId: string,
  version: number,
  createdBy: string | null,
): Promise<void> {
  const keyEnc = await sealSecret(tenantId, version, AuditFingerprint.newSecret())
  await tx.insert(auditFingerprintKeyTable).values({ tenantId, version, keyEnc, createdBy })
  await tx
    .update(tenantTable)
    .set({ updatedAt: sql`now()` })
    .where(eq(tenantTable.id, tenantId))
}

async function storedRows(tenantId: string): Promise<KeyRow[]> {
  return withTenantDbTransaction(tenantId, (tx) => selectRows(tx, tenantId))
}

async function rowsCreatingFirst(tenantId: string): Promise<KeyRow[]> {
  return withTenantDbTransaction(tenantId, async (tx) => {
    const existing = await selectRows(tx, tenantId)
    if (existing.length > 0) return existing
    await lockTenant(tx, tenantId)
    const recheck = await selectRows(tx, tenantId)
    if (recheck.length > 0) return recheck
    await insertVersion(tx, tenantId, FIRST_VERSION, null)
    return selectRows(tx, tenantId)
  })
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "unknown"
}

async function openReadable(tenantId: string, rows: readonly KeyRow[]): Promise<AuditFingerprint.Key[]> {
  const opened = await Promise.allSettled(rows.map((row) => openRow(tenantId, row)))
  const [newest] = opened
  if (newest?.status === "rejected") {
    logger.error("the current audit fingerprint key could not be opened", {
      security: true,
      event: "audit_fingerprint_key_unreadable",
      version: rows[0]?.version,
      errorName: errorName(newest.reason),
    })
    throw new Error("The current audit fingerprint key is unreadable")
  }
  return opened.flatMap((result, index) => {
    if (result.status === "fulfilled") return [result.value]
    logger.warn("an older audit fingerprint key could not be opened and is skipped", {
      security: true,
      event: "audit_fingerprint_key_unreadable",
      version: rows[index]?.version,
      errorName: errorName(result.reason),
    })
    return []
  })
}

function fresh(tenantId: string, now: number): readonly AuditFingerprint.Key[] | undefined {
  if (!cached || cached.tenantId !== tenantId || now - cached.at >= CACHE_TTL_MS) return undefined
  return cached.keys
}

async function loadKeys(tenantId: string, rows: () => Promise<KeyRow[]>): Promise<readonly AuditFingerprint.Key[]> {
  const now = Date.now()
  const hit = fresh(tenantId, now)
  if (hit && hit.length > 0) return hit
  const keys = await openReadable(tenantId, await rows())
  if (keys.length > 0) cached = { tenantId, keys, at: now }
  return keys
}

export async function auditFingerprintKeys(tenantId: string): Promise<readonly AuditFingerprint.Key[]> {
  return loadKeys(tenantId, () => storedRows(tenantId))
}

export async function currentAuditFingerprintKey(tenantId: string): Promise<AuditFingerprint.Key> {
  const [current] = await loadKeys(tenantId, () => rowsCreatingFirst(tenantId))
  if (!current) throw new Error("No audit fingerprint key is available")
  return current
}

export async function agentAuditFingerprintKey(tenantId: string): Promise<AuditFingerprint.Key> {
  return AuditFingerprint.purposeKey(await currentAuditFingerprintKey(tenantId), "pattern")
}

export async function usernameAuditFingerprint(tenantId: string, username: string): Promise<string> {
  const usernameKey = AuditFingerprint.purposeKey(await currentAuditFingerprintKey(tenantId), "username")
  return AuditFingerprint.username(usernameKey, username)
}

export async function rotateAuditFingerprintKey(tenantId: string, createdBy: string | null): Promise<number> {
  const version = await withTenantDbTransaction(tenantId, async (tx) => {
    await lockTenant(tx, tenantId)
    const [latest] = await selectRows(tx, tenantId)
    const next = (latest?.version ?? 0) + 1
    if (next > AuditFingerprint.MAX_VERSION) throw new Error("The audit fingerprint key cannot be rotated further")
    await insertVersion(tx, tenantId, next, createdBy)
    return next
  })
  cached = undefined
  return version
}

export async function auditFingerprintKeyVersions(tenantId: string): Promise<AuditFingerprintKeyVersion[]> {
  const rows = await withTenantDbTransaction(tenantId, (tx) =>
    tx
      .select({ version: auditFingerprintKeyTable.version, createdAt: auditFingerprintKeyTable.createdAt })
      .from(auditFingerprintKeyTable)
      .where(eq(auditFingerprintKeyTable.tenantId, tenantId))
      .orderBy(desc(auditFingerprintKeyTable.version)),
  )
  return rows.map((row) => ({ version: row.version, createdAt: row.createdAt.toISOString() }))
}

export function forgetAuditFingerprintKeys(): void {
  cached = undefined
}
