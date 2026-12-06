import { and, eq, sql } from "drizzle-orm"
import { db } from "#db"
import { tenantDataKeyTable, tenantDataKeyVersionTable } from "#schema"
import { getKeyProvider } from "./key-provider"
import { LEGACY_KEY_VERSION } from "./envelope"

export type TenantDataKey = { readonly version: number; readonly dekHex: string }

export type TenantKeyRing = {
  readonly active: (tenantId: string) => Promise<TenantDataKey>
  readonly forVersion: (tenantId: string, version: number) => Promise<string>
}

export type TenantDataKeyUnavailableReason = "missing" | "retired"

export class TenantDataKeyUnavailableError extends Error {
  constructor(readonly reason: TenantDataKeyUnavailableReason) {
    super("The tenant data key version needed to open this value is not available")
    this.name = "TenantDataKeyUnavailableError"
  }
}

export const RETIRED_WRAPPED_KEY = "retired:tenant-data-key-version-1"

const CACHE_TTL_MS = 5 * 60 * 1000
const cache = new Map<string, { dekHex: string; wrappedDek: string; at: number }>()

function cacheKey(tenantId: string, version: number): string {
  return `${tenantId}:${version}`
}

function randomDekHex(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")
}

async function unwrapCached(tenantId: string, version: number, wrappedDek: string): Promise<string> {
  const key = cacheKey(tenantId, version)
  const cached = cache.get(key)
  if (cached && cached.wrappedDek === wrappedDek && Date.now() - cached.at < CACHE_TTL_MS) return cached.dekHex
  const dekHex = await getKeyProvider().unwrapDek(wrappedDek, tenantId)
  cache.set(key, { dekHex, wrappedDek, at: Date.now() })
  return dekHex
}

async function loadActiveVersion(tenantId: string): Promise<{ version: number; wrappedDek: string } | undefined> {
  const [row] = await db()
    .select({ version: tenantDataKeyVersionTable.version, wrappedDek: tenantDataKeyVersionTable.wrappedDek })
    .from(tenantDataKeyVersionTable)
    .where(and(eq(tenantDataKeyVersionTable.tenantId, tenantId), eq(tenantDataKeyVersionTable.state, "active")))
    .limit(1)
  if (!row?.wrappedDek) return undefined
  return { version: row.version, wrappedDek: row.wrappedDek }
}

async function initialiseRing(tenantId: string): Promise<void> {
  const provider = getKeyProvider()
  const wrappedDek = await provider.wrapDek(randomDekHex(), tenantId)
  await db().transaction(async (tx) => {
    await tx
      .insert(tenantDataKeyTable)
      .values({ tenantId, provider: provider.id, wrappedDek, activeVersion: LEGACY_KEY_VERSION })
      .onConflictDoNothing()
    await tx.execute(sql`
      INSERT INTO ${tenantDataKeyVersionTable} ("tenant_id", "version", "provider", "wrapped_dek", "state", "created_at")
      SELECT k."tenant_id", ${LEGACY_KEY_VERSION}, k."provider", k."wrapped_dek", 'active', k."created_at"
      FROM ${tenantDataKeyTable} k
      WHERE k."tenant_id" = ${tenantId}
        AND k."wrapped_dek" <> ${RETIRED_WRAPPED_KEY}
        AND NOT EXISTS (SELECT 1 FROM ${tenantDataKeyVersionTable} v WHERE v."tenant_id" = ${tenantId})
      ON CONFLICT DO NOTHING
    `)
  })
}

const ringSchema = { present: false }

export async function tenantKeyRingReady(): Promise<boolean> {
  if (ringSchema.present) return true
  const [row] = Array.from(
    await db().execute(sql`
      SELECT to_regclass('tenant_data_key_version') IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = current_schema() AND table_name = 'tenant_data_key' AND column_name = 'active_version'
        ) AS "present"
    `),
  )
  const present = (row as { present?: unknown } | undefined)?.present === true
  if (present) ringSchema.present = true
  return present
}

async function legacyWrappedDek(tenantId: string): Promise<string | null | undefined> {
  const [row] = await db()
    .select({ wrappedDek: tenantDataKeyTable.wrappedDek })
    .from(tenantDataKeyTable)
    .where(eq(tenantDataKeyTable.tenantId, tenantId))
    .limit(1)
  if (!row) return undefined
  return row.wrappedDek === RETIRED_WRAPPED_KEY ? null : row.wrappedDek
}

async function legacyKey(tenantId: string): Promise<string> {
  const existing = await legacyWrappedDek(tenantId)
  if (existing) return unwrapCached(tenantId, LEGACY_KEY_VERSION, existing)
  if (existing === null) throw new TenantDataKeyUnavailableError("retired")
  const provider = getKeyProvider()
  const wrappedDek = await provider.wrapDek(randomDekHex(), tenantId)
  await db().execute(sql`
    INSERT INTO ${tenantDataKeyTable} ("tenant_id", "provider", "wrapped_dek")
    VALUES (${tenantId}, ${provider.id}, ${wrappedDek})
    ON CONFLICT DO NOTHING
  `)
  const stored = await legacyWrappedDek(tenantId)
  if (!stored) throw new TenantDataKeyUnavailableError("missing")
  return unwrapCached(tenantId, LEGACY_KEY_VERSION, stored)
}

async function withLegacyFallback<T>(ring: () => Promise<T>, legacy: () => Promise<T>): Promise<T> {
  return (await tenantKeyRingReady()) ? ring() : legacy()
}

export async function activeTenantDataKey(tenantId: string): Promise<TenantDataKey> {
  return withLegacyFallback(
    () => activeRingKey(tenantId),
    async () => ({ version: LEGACY_KEY_VERSION, dekHex: await legacyKey(tenantId) }),
  )
}

async function activeRingKey(tenantId: string): Promise<TenantDataKey> {
  const existing = await loadActiveVersion(tenantId)
  if (existing)
    return { version: existing.version, dekHex: await unwrapCached(tenantId, existing.version, existing.wrappedDek) }
  await initialiseRing(tenantId)
  const created = await loadActiveVersion(tenantId)
  if (!created) throw new TenantDataKeyUnavailableError("missing")
  return { version: created.version, dekHex: await unwrapCached(tenantId, created.version, created.wrappedDek) }
}

export async function tenantDataKeyForVersion(tenantId: string, version: number): Promise<string> {
  return withLegacyFallback(
    () => ringKeyForVersion(tenantId, version),
    async () => {
      if (version !== LEGACY_KEY_VERSION) throw new TenantDataKeyUnavailableError("missing")
      return legacyKey(tenantId)
    },
  )
}

async function ringKeyForVersion(tenantId: string, version: number): Promise<string> {
  const stored = await loadVersion(tenantId, version)
  if (!stored && version === LEGACY_KEY_VERSION) await initialiseRing(tenantId)
  const row = stored ?? (version === LEGACY_KEY_VERSION ? await loadVersion(tenantId, version) : undefined)
  if (!row) throw new TenantDataKeyUnavailableError("missing")
  if (row.state === "retired" || !row.wrappedDek) throw new TenantDataKeyUnavailableError("retired")
  return unwrapCached(tenantId, version, row.wrappedDek)
}

async function loadVersion(tenantId: string, version: number) {
  const [row] = await db()
    .select({ wrappedDek: tenantDataKeyVersionTable.wrappedDek, state: tenantDataKeyVersionTable.state })
    .from(tenantDataKeyVersionTable)
    .where(and(eq(tenantDataKeyVersionTable.tenantId, tenantId), eq(tenantDataKeyVersionTable.version, version)))
    .limit(1)
  return row
}

export const tenantKeyRing: TenantKeyRing = {
  active: activeTenantDataKey,
  forVersion: tenantDataKeyForVersion,
}

export async function getTenantDek(tenantId: string): Promise<string> {
  return tenantDataKeyForVersion(tenantId, LEGACY_KEY_VERSION)
}

export function clearTenantDekCache(tenantId?: string): void {
  if (!tenantId) {
    cache.clear()
    return
  }
  for (const key of [...cache.keys()].filter((entry) => entry.startsWith(`${tenantId}:`))) cache.delete(key)
}
