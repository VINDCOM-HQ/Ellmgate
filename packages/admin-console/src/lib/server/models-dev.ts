import { eq } from "drizzle-orm"
import { db } from "#db"
import { modelsDevCatalogTable } from "#schema"
import type { LlmConfig } from "@vindcom/platform-core/schemas/llm-config"
import { toModelLimit } from "#lib/server/model-limits.ts"
import { fetchModelsDevCatalogue } from "#lib/server/models-dev-fetch.ts"
import { logger } from "#lib/server/server-logger.ts"
import {
  parseModelsDevCatalogue,
  type ModelInfo,
  type ModelsDevData,
  type ProviderInfo,
} from "#lib/server/models-dev-catalogue.ts"

export type { ModelInfo, ModelsDevData, ProviderInfo } from "#lib/server/models-dev-catalogue.ts"

type StoredCatalogue = { readonly id: string; readonly data: ModelsDevData | null; readonly etag: string | null }

let memCache: ModelsDevData | null = null
let memCacheAt = 0
const MEM_CACHE_TTL_MS = 10 * 60 * 1000
const REFRESH_INTERVAL_MS = 6 * 60 * 60 * 1000
export const CATALOGUE_ETAG_PREFIX = "catalogue-v2:"

function reusableEtag(etag: string | null): string | null {
  return etag?.startsWith(CATALOGUE_ETAG_PREFIX) ? etag.slice(CATALOGUE_ETAG_PREFIX.length) : null
}

const STORED_ETAG_MAX_LENGTH = 512

function storedEtag(etag: string | null): string | null {
  const tagged = etag === null ? null : `${CATALOGUE_ETAG_PREFIX}${etag}`
  return tagged !== null && tagged.length <= STORED_ETAG_MAX_LENGTH ? tagged : null
}

function remember(data: ModelsDevData, at: number): ModelsDevData {
  memCache = data
  memCacheAt = at
  return data
}

async function readStoredCatalogue(): Promise<StoredCatalogue | null> {
  const [row] = await db()
    .select({ id: modelsDevCatalogTable.id, data: modelsDevCatalogTable.data, etag: modelsDevCatalogTable.etag })
    .from(modelsDevCatalogTable)
    .limit(1)
  if (!row) return null
  const data = parseModelsDevCatalogue(row.data)
  return { id: row.id, data, etag: data ? reusableEtag(row.etag) : null }
}

async function storeCatalogue(stored: StoredCatalogue | null, data: ModelsDevData, etag: string | null) {
  const values = { data, etag: storedEtag(etag), fetchedAt: new Date() }
  if (stored) {
    await db().update(modelsDevCatalogTable).set(values).where(eq(modelsDevCatalogTable.id, stored.id))
    return
  }
  await db().insert(modelsDevCatalogTable).values(values)
}

async function markCatalogueCurrent(stored: StoredCatalogue): Promise<void> {
  await db().update(modelsDevCatalogTable).set({ fetchedAt: new Date() }).where(eq(modelsDevCatalogTable.id, stored.id))
}

export async function refreshModelsDevCatalog(): Promise<void> {
  const stored = await readStoredCatalogue()
  const fetched = await fetchModelsDevCatalogue(stored?.etag ?? null)
  if (fetched.kind === "unchanged") {
    if (stored) await markCatalogueCurrent(stored)
    if (stored?.data) remember(stored.data, Date.now())
    return
  }
  await storeCatalogue(stored, fetched.data, fetched.etag)
  remember(fetched.data, Date.now())
}

async function readStoredData(now: number): Promise<ModelsDevData | null> {
  try {
    const stored = await readStoredCatalogue()
    return stored?.data ? remember(stored.data, now) : null
  } catch {
    return memCache
  }
}

export async function readModelsDevCatalog(): Promise<ModelsDevData | null> {
  const now = Date.now()
  if (memCache && now - memCacheAt < MEM_CACHE_TTL_MS) return memCache
  return readStoredData(now)
}

export async function getModelsDevData(): Promise<ModelsDevData> {
  return (await readModelsDevCatalog()) ?? {}
}

interface SchedulerState {
  intervalId: ReturnType<typeof setInterval> | null
  isRunning: boolean
}

const schedulerState: SchedulerState = { intervalId: null, isRunning: false }

async function refreshInBackground(): Promise<void> {
  try {
    await refreshModelsDevCatalog()
  } catch (error) {
    logger.warn("models.dev catalogue refresh failed; keeping the stored catalogue", {
      event: "models_dev.refresh_failed",
      errorName: error instanceof Error ? error.name : "unknown",
    })
  }
}

export function startModelsDevCatalogRefresh(intervalMs: number = REFRESH_INTERVAL_MS): void {
  if (process.env.MODELS_DEV_REFRESH_ENABLED === "false") return
  if (schedulerState.isRunning) return
  schedulerState.isRunning = true

  void refreshInBackground()

  schedulerState.intervalId = setInterval(() => {
    void refreshInBackground()
  }, intervalMs)
}

export function stopModelsDevCatalogRefresh(): void {
  if (schedulerState.intervalId) {
    clearInterval(schedulerState.intervalId)
    schedulerState.intervalId = null
  }
  schedulerState.isRunning = false
}

export function findModelInfo(data: ModelsDevData, providerId: string, modelId: string): ModelInfo | null {
  const provider = data[providerId]
  if (!provider) return null
  return provider.models[modelId] ?? null
}

export function findProviderInfo(data: ModelsDevData, providerId: string): ProviderInfo | null {
  return data[providerId] ?? null
}

export function findModelLimit(
  data: ModelsDevData,
  providerId: string,
  modelId: string,
): LlmConfig.ModelLimit | undefined {
  return toModelLimit(findModelInfo(data, providerId, modelId))
}
