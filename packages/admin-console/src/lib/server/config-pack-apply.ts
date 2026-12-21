import { db } from "#db"
import { logger } from "#lib/server/server-logger.ts"

export type ConflictStrategy = "skip" | "overwrite"

export interface ApplyResult {
  created: number
  updated: number
  skipped: number
  errors: string[]
  notes?: string[]
}

export type PackTransaction = Parameters<Parameters<ReturnType<typeof db>["transaction"]>[0]>[0]

export interface CollectionAdapter<Values> {
  readonly nameField: string
  readonly nameKey: (name: string) => string
  build(item: Record<string, unknown>): Values
  deleteAll(tx: PackTransaction, tenantId: string): Promise<void>
  existingNames(tx: PackTransaction, tenantId: string): Promise<string[]>
  insert(tx: PackTransaction, tenantId: string, values: Values): Promise<boolean>
  limitRefusal?(
    tx: PackTransaction,
    tenantId: string,
    names: readonly string[],
    replacing: boolean,
  ): Promise<string | null>
}

export interface SingletonAdapter<Values> {
  build(data: Record<string, unknown>): Values
  findId(tx: PackTransaction, tenantId: string): Promise<string | undefined>
  update(tx: PackTransaction, tenantId: string, id: string, values: Values): Promise<boolean>
  insert(tx: PackTransaction, tenantId: string, values: Values): Promise<boolean>
}

export const EXISTING_SETTINGS_KEPT =
  "This organisation already has these settings, so they were kept. Choose Replace all to replace them."

const COLLECTION_SAVE_FAILED = "Transaction failed: the items could not be saved"
const SETTINGS_SAVE_FAILED = "The settings could not be saved"

export function exactName(name: string): string {
  return name
}

export function caseInsensitiveName(name: string): string {
  return name.toLowerCase()
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

type ValidItem<Values> = { readonly name: string; readonly values: Values }

function validateItems<Values>(
  rawData: readonly unknown[],
  adapter: CollectionAdapter<Values>,
  result: ApplyResult,
): ValidItem<Values>[] {
  const validItems: ValidItem<Values>[] = []
  const seenKeys = new Set<string>()
  for (const item of rawData) {
    if (!isRecord(item)) {
      result.errors.push("Invalid item: expected an object")
      continue
    }
    const name = item[adapter.nameField]
    if (typeof name !== "string" || !name) {
      result.errors.push(`Item missing required field: ${adapter.nameField}`)
      continue
    }
    if (seenKeys.has(adapter.nameKey(name))) {
      result.errors.push(
        adapter.nameKey === caseInsensitiveName
          ? `${name}: another item in this pack has the same name ignoring case`
          : `${name}: another item in this pack has the same name`,
      )
      continue
    }
    try {
      validItems.push({ name, values: adapter.build(item) })
      seenKeys.add(adapter.nameKey(name))
    } catch (e) {
      result.errors.push(`${name}: ${e instanceof Error ? e.message : "failed to build values"}`)
    }
  }
  return validItems
}

async function insertCounted<Values>(
  tx: PackTransaction,
  tenantId: string,
  adapter: CollectionAdapter<Values>,
  item: ValidItem<Values>,
  result: ApplyResult,
): Promise<void> {
  if (await adapter.insert(tx, tenantId, item.values)) {
    result.created++
  } else {
    result.errors.push(`${item.name}: insert returned no rows`)
  }
}

export async function applyCollectionRows<Values>(
  tenantId: string,
  rawData: unknown,
  adapter: CollectionAdapter<Values>,
  strategy: ConflictStrategy,
): Promise<ApplyResult> {
  if (!Array.isArray(rawData)) {
    return { created: 0, updated: 0, skipped: 0, errors: ["Expected an array"] }
  }
  const result: ApplyResult = { created: 0, updated: 0, skipped: 0, errors: [] }
  const validItems = validateItems(rawData, adapter, result)
  if (validItems.length === 0) return result

  try {
    await db().transaction(async (tx) => {
      const replacing = strategy === "overwrite"
      const existing = replacing
        ? new Set<string>()
        : new Set((await adapter.existingNames(tx, tenantId)).map(adapter.nameKey))
      const fresh = validItems.filter((item) => !existing.has(adapter.nameKey(item.name)))
      const refusal = adapter.limitRefusal
        ? await adapter.limitRefusal(
            tx,
            tenantId,
            fresh.map((item) => item.name),
            replacing,
          )
        : null
      if (refusal !== null) {
        result.errors.push(refusal)
        return
      }
      if (replacing) await adapter.deleteAll(tx, tenantId)
      result.skipped += validItems.length - fresh.length
      for (const item of fresh) await insertCounted(tx, tenantId, adapter, item, result)
    })
  } catch {
    logger.error("config pack collection import failed", { tenantId, nameField: adapter.nameField })
    result.errors.push(COLLECTION_SAVE_FAILED)
  }
  return result
}

export function existingSettingsKept(): ApplyResult {
  return { created: 0, updated: 0, skipped: 1, errors: [], notes: [EXISTING_SETTINGS_KEPT] }
}

export async function keepsExistingSettings<Values>(
  tenantId: string,
  rawData: unknown,
  adapter: SingletonAdapter<Values>,
  strategy: ConflictStrategy,
): Promise<boolean> {
  if (strategy !== "skip" || !isRecord(rawData)) return false
  const existingId = await db().transaction((tx) => adapter.findId(tx, tenantId))
  return existingId !== undefined
}

export async function applySingletonRow<Values>(
  tenantId: string,
  rawData: unknown,
  adapter: SingletonAdapter<Values>,
  strategy: ConflictStrategy,
): Promise<ApplyResult> {
  if (!isRecord(rawData)) {
    return { created: 0, updated: 0, skipped: 0, errors: ["Expected an object"] }
  }
  let values: Values
  try {
    values = adapter.build(rawData)
  } catch (e) {
    return { created: 0, updated: 0, skipped: 0, errors: [e instanceof Error ? e.message : "Invalid settings"] }
  }
  try {
    const outcome = await db().transaction(async (tx) => {
      const existingId = await adapter.findId(tx, tenantId)
      if (existingId !== undefined && strategy === "skip") return "kept" as const
      if (existingId !== undefined) {
        return (await adapter.update(tx, tenantId, existingId, values)) ? ("updated" as const) : null
      }
      return (await adapter.insert(tx, tenantId, values)) ? ("created" as const) : null
    })
    if (!outcome) {
      return { created: 0, updated: 0, skipped: 0, errors: ["Operation returned no rows"] }
    }
    if (outcome === "kept") return existingSettingsKept()
    return outcome === "created"
      ? { created: 1, updated: 0, skipped: 0, errors: [] }
      : { created: 0, updated: 1, skipped: 0, errors: [] }
  } catch {
    logger.error("config pack settings import failed", { tenantId })
    return { created: 0, updated: 0, skipped: 0, errors: [SETTINGS_SAVE_FAILED] }
  }
}
