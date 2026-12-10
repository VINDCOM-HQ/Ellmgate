import { eq, sql } from "drizzle-orm"
import { withTenantDbTransaction } from "#db"
import { documentSettingsTable, tenantTable } from "#schema"
import { DocumentSettings } from "@vindcom/platform-core/schemas/document-settings"
import { computeETag, safeTableFallback } from "#lib/server/api-utils.ts"
import { assertIfMatch, type IfMatch } from "#lib/server/conditional-request.ts"

type TenantExecutor = Parameters<Parameters<typeof withTenantDbTransaction>[1]>[0]
type SettingsRow = typeof documentSettingsTable.$inferSelect

export type VersionedDocumentSettings = { readonly view: DocumentSettings.View; readonly etag: string }

export type SavedDocumentSettings = VersionedDocumentSettings & {
  readonly rowId: string
  readonly before: DocumentSettings.View
}

export function documentSettingsView(row: SettingsRow | undefined): DocumentSettings.View {
  if (!row) return DocumentSettings.UNCONFIGURED
  return { pagePreviewsToModel: row.pagePreviewsToModel, updatedAt: row.updatedAt.toISOString() }
}

function etagOf(view: DocumentSettings.View): Promise<string> {
  return computeETag({ pagePreviewsToModel: view.pagePreviewsToModel })
}

async function versioned(view: DocumentSettings.View): Promise<VersionedDocumentSettings> {
  return { view, etag: await etagOf(view) }
}

async function selectRow(tx: TenantExecutor, tenantId: string): Promise<SettingsRow | undefined> {
  const [row] = await tx
    .select()
    .from(documentSettingsTable)
    .where(eq(documentSettingsTable.tenantId, tenantId))
    .limit(1)
  return row
}

async function lockRow(tx: TenantExecutor, tenantId: string): Promise<SettingsRow> {
  const [row] = await tx
    .select()
    .from(documentSettingsTable)
    .where(eq(documentSettingsTable.tenantId, tenantId))
    .for("update")
  if (!row) throw new Error("document settings row could not be locked")
  return row
}

async function readRow(tenantId: string): Promise<SettingsRow | undefined> {
  return withTenantDbTransaction(tenantId, (tx) => selectRow(tx, tenantId))
}

export async function readDocumentSettings(tenantId: string): Promise<VersionedDocumentSettings> {
  return versioned(documentSettingsView(await readRow(tenantId)))
}

export async function loadPagePreviewsSwitch(tenantId: string): Promise<boolean> {
  const row = await readRow(tenantId).catch(safeTableFallback<SettingsRow | undefined>(undefined))
  return documentSettingsView(row).pagePreviewsToModel
}

async function writeSwitch(
  tx: TenantExecutor,
  tenantId: string,
  update: DocumentSettings.Update,
  updatedBy: string | null,
): Promise<SettingsRow> {
  const [row] = await tx
    .update(documentSettingsTable)
    .set({ pagePreviewsToModel: update.pagePreviewsToModel, updatedBy, updatedAt: new Date() })
    .where(eq(documentSettingsTable.tenantId, tenantId))
    .returning()
  if (!row) throw new Error("document settings row could not be updated")
  await tx
    .update(tenantTable)
    .set({ updatedAt: sql`now()` })
    .where(eq(tenantTable.id, tenantId))
  return row
}

export async function saveDocumentSettings(
  tenantId: string,
  precondition: IfMatch,
  update: DocumentSettings.Update,
  updatedBy: string | null,
): Promise<SavedDocumentSettings> {
  return withTenantDbTransaction(tenantId, async (tx) => {
    const created = await tx
      .insert(documentSettingsTable)
      .values({ tenantId, updatedBy })
      .onConflictDoNothing({ target: documentSettingsTable.tenantId })
      .returning({ id: documentSettingsTable.id })
    const locked = await lockRow(tx, tenantId)
    const before = created.length > 0 ? DocumentSettings.UNCONFIGURED : documentSettingsView(locked)
    assertIfMatch(precondition, await etagOf(before))
    const changed = created.length > 0 || locked.pagePreviewsToModel !== update.pagePreviewsToModel
    const row = changed ? await writeSwitch(tx, tenantId, update, updatedBy) : locked
    const saved = await versioned(documentSettingsView(row))
    return { ...saved, rowId: row.id, before }
  })
}
