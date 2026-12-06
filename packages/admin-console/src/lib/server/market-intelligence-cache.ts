import type { z } from "zod"
import { and, eq } from "drizzle-orm"
import { db } from "#db"
import { marketIntelligenceCacheTable } from "#schema"
import { marketIntelligenceNotLoaded } from "#lib/server/price-per-token-errors.ts"

const STALE_AFTER_MS = 6 * 60 * 60 * 1000

export type MarketDataSnapshot<T> = {
  readonly data: T
  readonly fetchedAt: Date
  readonly stale: boolean
}

async function readCache(tenantId: string, dataset: string): Promise<{ data: unknown; fetchedAt: Date } | null> {
  const rows = await db()
    .select({ data: marketIntelligenceCacheTable.data, fetchedAt: marketIntelligenceCacheTable.fetchedAt })
    .from(marketIntelligenceCacheTable)
    .where(and(eq(marketIntelligenceCacheTable.tenantId, tenantId), eq(marketIntelligenceCacheTable.dataset, dataset)))
    .limit(1)
  return rows[0] ?? null
}

async function writeCache(tenantId: string, dataset: string, data: unknown, fetchedAt: Date): Promise<void> {
  await db()
    .insert(marketIntelligenceCacheTable)
    .values({ tenantId, dataset, data, fetchedAt })
    .onConflictDoUpdate({
      target: [marketIntelligenceCacheTable.tenantId, marketIntelligenceCacheTable.dataset],
      set: { data, fetchedAt },
    })
}

export async function readMarketData<T>(
  tenantId: string,
  dataset: string,
  schema: z.ZodType<T>,
): Promise<MarketDataSnapshot<T>> {
  const cached = await readCache(tenantId, dataset)
  const parsed = cached ? schema.safeParse(cached.data) : null
  if (!cached || !parsed?.success) throw marketIntelligenceNotLoaded()
  return {
    data: parsed.data,
    fetchedAt: cached.fetchedAt,
    stale: Date.now() - cached.fetchedAt.getTime() >= STALE_AFTER_MS,
  }
}

export async function refreshMarketData<T>(
  tenantId: string,
  dataset: string,
  fetcher: () => Promise<T>,
): Promise<{ readonly fetchedAt: Date }> {
  const data = await fetcher()
  const fetchedAt = new Date()
  await writeCache(tenantId, dataset, data, fetchedAt)
  return { fetchedAt }
}
