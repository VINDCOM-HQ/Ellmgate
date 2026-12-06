import { and, eq } from "drizzle-orm"
import { db } from "#db"
import { gettingStartedTaskProgressTable, gettingStartedUserStateTable } from "#schema"
import {
  GETTING_STARTED_TASK_DEFINITIONS,
  type GettingStartedCompletionFlags,
  shouldPreserveCompletedAgentsTask,
} from "#lib/getting-started/tasks.ts"

export type GettingStartedTaskProgressStatus = "pending" | "complete"

export type GettingStartedUserState = {
  checklistDismissed: boolean
}

type ProgressRow = typeof gettingStartedTaskProgressTable.$inferSelect

async function loadProgressRows(tenantId: string): Promise<Map<string, ProgressRow>> {
  const rows = await db()
    .select()
    .from(gettingStartedTaskProgressTable)
    .where(eq(gettingStartedTaskProgressTable.tenantId, tenantId))
  return new Map(rows.map((row) => [row.taskId, row]))
}

async function seedMissingProgressRows(
  tenantId: string,
  missingTaskIds: readonly string[],
  inferred: GettingStartedCompletionFlags,
  dbUserId: string | undefined,
): Promise<boolean> {
  if (missingTaskIds.length === 0) return true
  const now = new Date()
  const inserted = await db()
    .insert(gettingStartedTaskProgressTable)
    .values(
      missingTaskIds.map((taskId) => {
        const isComplete = inferred[taskId] === true
        return {
          tenantId,
          taskId,
          status: isComplete ? ("complete" as const) : ("pending" as const),
          completedAt: isComplete ? now : null,
          completedByUserId: isComplete ? (dbUserId ?? null) : null,
        }
      }),
    )
    .onConflictDoNothing({ target: [gettingStartedTaskProgressTable.tenantId, gettingStartedTaskProgressTable.taskId] })
    .returning({ taskId: gettingStartedTaskProgressTable.taskId })
  return inserted.length === missingTaskIds.length
}

async function reconcileProgressRow(
  existing: ProgressRow,
  isComplete: boolean,
  dbUserId: string | undefined,
): Promise<boolean> {
  const nextStatus: GettingStartedTaskProgressStatus = isComplete ? "complete" : "pending"
  if (existing.status === nextStatus) return existing.status === "complete"
  await db()
    .update(gettingStartedTaskProgressTable)
    .set(
      isComplete
        ? { status: "complete", completedAt: new Date(), completedByUserId: dbUserId ?? null }
        : { status: "pending", completedAt: null, completedByUserId: null },
    )
    .where(eq(gettingStartedTaskProgressTable.id, existing.id))
  return isComplete
}

export async function syncGettingStartedTaskProgress(
  tenantId: string,
  inferred: GettingStartedCompletionFlags,
  dbUserId?: string,
): Promise<GettingStartedCompletionFlags> {
  const taskIds = GETTING_STARTED_TASK_DEFINITIONS.map((task) => task.id)
  const initialRows = await loadProgressRows(tenantId)
  const missingTaskIds = taskIds.filter((taskId) => !initialRows.has(taskId))
  const seededAll = await seedMissingProgressRows(tenantId, missingTaskIds, inferred, dbUserId)
  const rowsByTaskId = seededAll && missingTaskIds.length === 0 ? initialRows : await loadProgressRows(tenantId)
  const synced: GettingStartedCompletionFlags = {}

  for (const taskId of taskIds) {
    const isComplete = inferred[taskId] === true
    const existing = rowsByTaskId.get(taskId)
    if (shouldPreserveCompletedAgentsTask(taskId, existing?.status)) {
      synced[taskId] = true
      continue
    }
    synced[taskId] = existing ? await reconcileProgressRow(existing, isComplete, dbUserId) : isComplete
  }

  return synced
}

export async function loadGettingStartedUserState(
  tenantId: string,
  dbUserId: string,
): Promise<GettingStartedUserState> {
  const [row] = await db()
    .select({ checklistDismissedAt: gettingStartedUserStateTable.checklistDismissedAt })
    .from(gettingStartedUserStateTable)
    .where(and(eq(gettingStartedUserStateTable.tenantId, tenantId), eq(gettingStartedUserStateTable.userId, dbUserId)))
    .limit(1)

  return {
    checklistDismissed: row?.checklistDismissedAt != null,
  }
}

export async function dismissGettingStartedChecklist(tenantId: string, dbUserId: string): Promise<void> {
  const dismissedAt = new Date()
  await db()
    .insert(gettingStartedUserStateTable)
    .values({
      tenantId,
      userId: dbUserId,
      checklistDismissedAt: dismissedAt,
    })
    .onConflictDoUpdate({
      target: [gettingStartedUserStateTable.tenantId, gettingStartedUserStateTable.userId],
      set: {
        checklistDismissedAt: dismissedAt,
      },
    })
}

export async function clearGettingStartedChecklistDismissedForTenant(tenantId: string): Promise<void> {
  await db()
    .update(gettingStartedUserStateTable)
    .set({ checklistDismissedAt: null })
    .where(eq(gettingStartedUserStateTable.tenantId, tenantId))
}

export async function clearGettingStartedChecklistDismissed(tenantId: string, dbUserId: string): Promise<void> {
  await db()
    .insert(gettingStartedUserStateTable)
    .values({
      tenantId,
      userId: dbUserId,
      checklistDismissedAt: null,
    })
    .onConflictDoUpdate({
      target: [gettingStartedUserStateTable.tenantId, gettingStartedUserStateTable.userId],
      set: {
        checklistDismissedAt: null,
      },
    })
}
