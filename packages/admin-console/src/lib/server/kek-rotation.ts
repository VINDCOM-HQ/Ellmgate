import { db } from "#db"
import { tenantDataKeyTable, tenantDataKeyVersionTable } from "#schema"
import { Encryption } from "@vindcom/platform-core/security/encryption"
import { env } from "#runtime-env"
import { and, eq, isNotNull, ne } from "drizzle-orm"
import { logger } from "./server-logger"
import { RETIRED_WRAPPED_KEY } from "./tenant-dek"

export async function rewrapDek(wrappedDek: string, oldKek: string, newKek: string): Promise<string> {
  const dekHex = await Encryption.decrypt(wrappedDek, oldKek)
  return Encryption.encrypt(dekHex, newKek)
}

type WrappedRow = { readonly tenantId: string; readonly version: number | null; readonly wrappedDek: string }

async function builtinWrappedKeys(): Promise<WrappedRow[]> {
  const legacy = await db()
    .select({ tenantId: tenantDataKeyTable.tenantId, wrappedDek: tenantDataKeyTable.wrappedDek })
    .from(tenantDataKeyTable)
    .where(and(eq(tenantDataKeyTable.provider, "builtin"), ne(tenantDataKeyTable.wrappedDek, RETIRED_WRAPPED_KEY)))
  const versions = await db()
    .select({
      tenantId: tenantDataKeyVersionTable.tenantId,
      version: tenantDataKeyVersionTable.version,
      wrappedDek: tenantDataKeyVersionTable.wrappedDek,
    })
    .from(tenantDataKeyVersionTable)
    .where(and(eq(tenantDataKeyVersionTable.provider, "builtin"), isNotNull(tenantDataKeyVersionTable.wrappedDek)))
  return [...legacy.map((row) => ({ ...row, version: null })), ...versions].flatMap((row) =>
    row.wrappedDek ? [{ tenantId: row.tenantId, version: row.version, wrappedDek: row.wrappedDek }] : [],
  )
}

async function storeRewrapped(row: WrappedRow, next: string): Promise<void> {
  if (row.version === null) {
    await db()
      .update(tenantDataKeyTable)
      .set({ wrappedDek: next, rotatedAt: new Date() })
      .where(
        and(
          eq(tenantDataKeyTable.tenantId, row.tenantId),
          eq(tenantDataKeyTable.provider, "builtin"),
          eq(tenantDataKeyTable.wrappedDek, row.wrappedDek),
        ),
      )
    return
  }
  await db()
    .update(tenantDataKeyVersionTable)
    .set({ wrappedDek: next })
    .where(
      and(
        eq(tenantDataKeyVersionTable.tenantId, row.tenantId),
        eq(tenantDataKeyVersionTable.version, row.version),
        eq(tenantDataKeyVersionTable.wrappedDek, row.wrappedDek),
      ),
    )
}

async function rewrapOne(row: WrappedRow, previous: string, current: string): Promise<boolean> {
  try {
    await storeRewrapped(row, await rewrapDek(row.wrappedDek, previous, current))
    return true
  } catch {
    try {
      await Encryption.decrypt(row.wrappedDek, current)
    } catch {
      logger.error("KEK rotation: tenant DEK unwraps with neither the previous nor current key", {
        tenantId: row.tenantId,
        version: row.version,
      })
    }
    return false
  }
}

export async function rewrapBuiltinDeks(): Promise<number> {
  const previous = env().ENCRYPTION_KEY_PREVIOUS
  if (!previous) return 0
  const current = env().ENCRYPTION_KEY

  let rows: WrappedRow[]
  try {
    rows = await builtinWrappedKeys()
  } catch (err) {
    logger.error("KEK rotation: scan failed", { error: err })
    return 0
  }

  const outcomes = await rows.reduce<Promise<number>>(
    async (running, row) => (await running) + ((await rewrapOne(row, previous, current)) ? 1 : 0),
    Promise.resolve(0),
  )

  if (outcomes > 0) {
    logger.info("KEK rotation: re-wrapped tenant DEKs from the previous KEK to the current KEK", {
      rewrapped: outcomes,
    })
  }
  return outcomes
}
