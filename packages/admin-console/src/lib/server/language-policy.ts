import { eq } from "drizzle-orm"
import { withTenantDbTransaction } from "#db"
import { languagePolicyTable } from "#schema"
import { LanguagePolicy } from "@vindcom/platform-core/schemas/language-policy"

type TenantExecutor = Parameters<Parameters<typeof withTenantDbTransaction>[1]>[0]

type LanguagePolicyRow = {
  readonly language: string
  readonly spelling: string | null
  readonly formality: string
  readonly forbiddenCharacters: unknown
  readonly forbiddenPhrases: unknown
  readonly styleGuide: string
  readonly enabled: boolean
  readonly updatedAt: Date | string | null
}

export type StoredLanguagePolicy = {
  readonly policy: LanguagePolicy.Managed
  readonly configured: boolean
  readonly updatedAt: string | null
}

export type LanguagePolicyChange = {
  readonly before: LanguagePolicy.Managed
  readonly after: StoredLanguagePolicy
  readonly created: boolean
}

const UNCONFIGURED: StoredLanguagePolicy = { policy: LanguagePolicy.DEFAULTS, configured: false, updatedAt: null }

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : []
}

function isoTimestamp(value: Date | string | null): string | null {
  if (value === null) return null
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

export function rowToStoredLanguagePolicy(row: LanguagePolicyRow): StoredLanguagePolicy {
  return {
    policy: LanguagePolicy.toManaged({
      language: row.language,
      spelling: row.spelling,
      formality: row.formality,
      forbiddenCharacters: stringList(row.forbiddenCharacters),
      forbiddenPhrases: stringList(row.forbiddenPhrases),
      styleGuide: row.styleGuide,
      enabled: row.enabled,
    }),
    configured: true,
    updatedAt: isoTimestamp(row.updatedAt),
  }
}

async function selectRow(tx: TenantExecutor, tenantId: string): Promise<LanguagePolicyRow | undefined> {
  const [row] = await tx
    .select({
      language: languagePolicyTable.language,
      spelling: languagePolicyTable.spelling,
      formality: languagePolicyTable.formality,
      forbiddenCharacters: languagePolicyTable.forbiddenCharacters,
      forbiddenPhrases: languagePolicyTable.forbiddenPhrases,
      styleGuide: languagePolicyTable.styleGuide,
      enabled: languagePolicyTable.enabled,
      updatedAt: languagePolicyTable.updatedAt,
    })
    .from(languagePolicyTable)
    .where(eq(languagePolicyTable.tenantId, tenantId))
    .limit(1)
  return row
}

function columnValues(policy: LanguagePolicy.Managed) {
  return {
    language: policy.language,
    spelling: policy.spelling ?? null,
    formality: policy.formality,
    forbiddenCharacters: [...policy.forbiddenCharacters],
    forbiddenPhrases: [...policy.forbiddenPhrases],
    styleGuide: policy.styleGuide,
    enabled: policy.enabled,
  }
}

async function upsert(tx: TenantExecutor, tenantId: string, policy: LanguagePolicy.Managed): Promise<void> {
  const values = columnValues(policy)
  await tx
    .insert(languagePolicyTable)
    .values({ tenantId, ...values })
    .onConflictDoUpdate({
      target: languagePolicyTable.tenantId,
      set: { ...values, updatedAt: new Date() },
    })
}

export async function loadLanguagePolicy(tenantId: string): Promise<StoredLanguagePolicy> {
  const row = await withTenantDbTransaction(tenantId, (tx) => selectRow(tx, tenantId))
  return row ? rowToStoredLanguagePolicy(row) : UNCONFIGURED
}

export async function resolveManagedLanguagePolicy(tenantId: string): Promise<LanguagePolicy.Managed> {
  return (await loadLanguagePolicy(tenantId)).policy
}

export async function saveLanguagePolicy(
  tenantId: string,
  update: LanguagePolicy.Update,
): Promise<LanguagePolicyChange> {
  return withTenantDbTransaction(tenantId, async (tx) => {
    const existing = await selectRow(tx, tenantId)
    const before = existing ? rowToStoredLanguagePolicy(existing).policy : LanguagePolicy.DEFAULTS
    const next = LanguagePolicy.applyUpdate(before, update)
    await upsert(tx, tenantId, next)
    const saved = await selectRow(tx, tenantId)
    if (!saved) throw new Error("Language policy was not saved")
    return { before, after: rowToStoredLanguagePolicy(saved), created: !existing }
  })
}

export async function createLanguagePolicyIfAbsent(tenantId: string, policy: LanguagePolicy.Managed): Promise<boolean> {
  const values = columnValues(policy)
  return withTenantDbTransaction(tenantId, async (tx) => {
    const created = await tx
      .insert(languagePolicyTable)
      .values({ tenantId, ...values })
      .onConflictDoNothing({ target: languagePolicyTable.tenantId })
      .returning({ tenantId: languagePolicyTable.tenantId })
    return created.length > 0
  })
}

export async function replaceLanguagePolicy(
  tenantId: string,
  policy: LanguagePolicy.Managed,
): Promise<LanguagePolicyChange> {
  const update: LanguagePolicy.Update = {
    language: policy.language,
    spelling: policy.spelling ?? null,
    formality: policy.formality,
    forbiddenCharacters: [...policy.forbiddenCharacters],
    forbiddenPhrases: [...policy.forbiddenPhrases],
    styleGuide: policy.styleGuide,
    enabled: policy.enabled,
  }
  return saveLanguagePolicy(tenantId, update)
}
