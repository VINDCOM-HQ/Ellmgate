import { eq } from "drizzle-orm"
import { withTenantDbTransaction } from "#db"
import { memoryPolicyTable } from "#schema"
import { MemoryPolicy } from "@vindcom/platform-core/schemas/memory-policy"
import { ApiError } from "#lib/server/api-utils.ts"
import { logger } from "#lib/server/server-logger.ts"

type TenantExecutor = Parameters<Parameters<typeof withTenantDbTransaction>[1]>[0]

type MemoryPolicyRow = {
  readonly enabled: unknown
  readonly retentionDays: unknown
  readonly maxFactsPerWorkspace: unknown
  readonly disallowedHalls: unknown
  readonly digestTokens: unknown
  readonly updatedAt: Date | string | null
}

export type StoredMemoryPolicy = {
  readonly policy: MemoryPolicy.Settings
  readonly configured: boolean
  readonly invalid: boolean
  readonly updatedAt: string | null
}

export type MemoryPolicyChange = {
  readonly before: MemoryPolicy.Settings
  readonly after: StoredMemoryPolicy
  readonly created: boolean
}

export const INVALID_STORED_POLICY_MESSAGE =
  "The saved workspace memory policy is invalid. Send every setting to replace it."

const UNCONFIGURED: StoredMemoryPolicy = {
  policy: MemoryPolicy.DEFAULTS,
  configured: false,
  invalid: false,
  updatedAt: null,
}

function isoTimestamp(value: Date | string | null): string | null {
  if (value === null) return null
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

export function rowToStoredMemoryPolicy(row: MemoryPolicyRow, tenantId: string): StoredMemoryPolicy {
  const parsed = MemoryPolicy.Settings.safeParse({
    enabled: row.enabled,
    retentionDays: row.retentionDays,
    maxFactsPerWorkspace: row.maxFactsPerWorkspace,
    disallowedHalls: row.disallowedHalls,
    digestTokens: row.digestTokens,
  })
  if (!parsed.success) {
    logger.warn("stored workspace memory policy is invalid; treating it as off", { tenantId })
  }
  return {
    policy: parsed.success ? parsed.data : MemoryPolicy.DEFAULTS,
    configured: true,
    invalid: !parsed.success,
    updatedAt: isoTimestamp(row.updatedAt),
  }
}

async function selectRow(tx: TenantExecutor, tenantId: string): Promise<MemoryPolicyRow | undefined> {
  const [row] = await tx
    .select({
      enabled: memoryPolicyTable.enabled,
      retentionDays: memoryPolicyTable.retentionDays,
      maxFactsPerWorkspace: memoryPolicyTable.maxFactsPerWorkspace,
      disallowedHalls: memoryPolicyTable.disallowedHalls,
      digestTokens: memoryPolicyTable.digestTokens,
      updatedAt: memoryPolicyTable.updatedAt,
    })
    .from(memoryPolicyTable)
    .where(eq(memoryPolicyTable.tenantId, tenantId))
    .limit(1)
  return row
}

function columnValues(policy: MemoryPolicy.Settings) {
  return {
    enabled: policy.enabled,
    retentionDays: policy.retentionDays,
    maxFactsPerWorkspace: policy.maxFactsPerWorkspace,
    disallowedHalls: [...policy.disallowedHalls],
    digestTokens: policy.digestTokens,
  }
}

async function upsert(tx: TenantExecutor, tenantId: string, policy: MemoryPolicy.Settings): Promise<void> {
  const values = columnValues(policy)
  await tx
    .insert(memoryPolicyTable)
    .values({ tenantId, ...values })
    .onConflictDoUpdate({ target: memoryPolicyTable.tenantId, set: { ...values, updatedAt: new Date() } })
}

function isFullUpdate(update: MemoryPolicy.Update): boolean {
  return MemoryPolicy.SETTING_KEYS.every((key) => update[key] !== undefined)
}

export async function loadMemoryPolicy(tenantId: string): Promise<StoredMemoryPolicy> {
  const row = await withTenantDbTransaction(tenantId, (tx) => selectRow(tx, tenantId))
  return row ? rowToStoredMemoryPolicy(row, tenantId) : UNCONFIGURED
}

export async function loadAgentMemoryPolicy(tenantId: string): Promise<MemoryPolicy.Managed> {
  try {
    return MemoryPolicy.toManaged((await loadMemoryPolicy(tenantId)).policy)
  } catch {
    logger.error("workspace memory policy could not be loaded for agent delivery; sending memory off", { tenantId })
    return { ...MemoryPolicy.toManaged(MemoryPolicy.DEFAULTS), enabled: false }
  }
}

export async function saveMemoryPolicy(tenantId: string, update: MemoryPolicy.Update): Promise<MemoryPolicyChange> {
  return withTenantDbTransaction(tenantId, async (tx) => {
    const existing = await selectRow(tx, tenantId)
    const current = existing ? rowToStoredMemoryPolicy(existing, tenantId) : UNCONFIGURED
    if (current.invalid && !isFullUpdate(update)) {
      throw new ApiError(409, INVALID_STORED_POLICY_MESSAGE)
    }
    const next = MemoryPolicy.applyUpdate(current.policy, update)
    await upsert(tx, tenantId, next)
    const saved = await selectRow(tx, tenantId)
    if (!saved) throw new Error("Memory policy was not saved")
    return { before: current.policy, after: rowToStoredMemoryPolicy(saved, tenantId), created: !existing }
  })
}

export async function replaceMemoryPolicy(
  tenantId: string,
  policy: MemoryPolicy.Settings,
): Promise<MemoryPolicyChange> {
  return saveMemoryPolicy(tenantId, MemoryPolicy.Update.parse(policy))
}

export async function createMemoryPolicyIfAbsent(tenantId: string, policy: MemoryPolicy.Settings): Promise<boolean> {
  const values = columnValues(MemoryPolicy.Settings.parse(policy))
  return withTenantDbTransaction(tenantId, async (tx) => {
    const created = await tx
      .insert(memoryPolicyTable)
      .values({ tenantId, ...values })
      .onConflictDoNothing({ target: memoryPolicyTable.tenantId })
      .returning({ tenantId: memoryPolicyTable.tenantId })
    return created.length > 0
  })
}

export function buildMemoryPolicyAuditDetails(before: MemoryPolicy.Settings, after: MemoryPolicy.Settings) {
  return { section: "memory-policy", before, after, changed: MemoryPolicy.changedKeys(before, after) }
}
