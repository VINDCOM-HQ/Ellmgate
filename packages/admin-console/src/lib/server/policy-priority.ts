import { and, eq, sql } from "drizzle-orm"
import { db } from "#db"
import { policyTable } from "#schema"
import { ApiError } from "#lib/server/api-utils.ts"
import {
  assignPriorities,
  isPriorityOrdered,
  nextFreePriority,
  nextPriorityAfter,
  precedenceOrder,
  sameMembers,
} from "#lib/policy-order.ts"

export const PRIORITY_CONSTRAINT = "policy_priority_unique"

type Executor = Pick<ReturnType<typeof db>, "select">

type PriorityRow = { readonly id: string; readonly name: string; readonly type: string; readonly priority: number }

export type MovedPolicy = { readonly id: string; readonly from: number; readonly to: number }

export type Reordered = {
  readonly before: readonly string[]
  readonly after: readonly string[]
  readonly moved: readonly MovedPolicy[]
}

async function orderedPolicies(executor: Executor, tenantId: string): Promise<PriorityRow[]> {
  const rows = await executor
    .select({ id: policyTable.id, name: policyTable.name, type: policyTable.type, priority: policyTable.priority })
    .from(policyTable)
    .where(eq(policyTable.tenantId, tenantId))
  return rows.filter((row) => isPriorityOrdered(row.type))
}

export function priorityTaken(priority: number, suggested: number): ApiError {
  return new ApiError(
    409,
    `Another policy already has priority ${priority}. Each policy needs its own priority; ${suggested} is free.`,
    "policy_priority_taken",
    { details: { priority, suggestedPriority: suggested } },
  )
}

export async function priorityForCreate(tenantId: string, type: string, requested: number | undefined): Promise<number> {
  if (!isPriorityOrdered(type)) return requested ?? 0
  const rows = await orderedPolicies(db(), tenantId)
  if (requested === undefined) return nextPriorityAfter(rows)
  const taken = rows.map((row) => row.priority)
  if (taken.includes(requested)) throw priorityTaken(requested, nextFreePriority(taken, requested))
  return requested
}

export async function assertPriorityFree(
  tenantId: string,
  type: string,
  priority: number,
  policyId: string,
): Promise<void> {
  if (!isPriorityOrdered(type)) return
  const taken = (await orderedPolicies(db(), tenantId)).filter((row) => row.id !== policyId).map((row) => row.priority)
  if (taken.includes(priority)) throw priorityTaken(priority, nextFreePriority(taken, priority))
}

function errorCode(error: unknown): { code?: unknown; constraint?: unknown } {
  if (!error || typeof error !== "object") return {}
  const direct = error as { code?: unknown; constraint_name?: unknown; cause?: unknown }
  if (direct.code !== undefined) return { code: direct.code, constraint: direct.constraint_name }
  return errorCode(direct.cause)
}

export function isPriorityConflict(error: unknown): boolean {
  const { code, constraint } = errorCode(error)
  return code === "23P01" && (constraint === undefined || constraint === PRIORITY_CONSTRAINT)
}

export async function withPriorityConflict<T>(priority: number, write: () => Promise<T>): Promise<T> {
  try {
    return await write()
  } catch (error) {
    if (isPriorityConflict(error)) throw priorityTaken(priority, priority + 1)
    throw error
  }
}

export function staleOrder(): ApiError {
  return new ApiError(
    409,
    "The policy list changed since this page loaded. Reload the policies and try again.",
    "policy_order_stale",
  )
}

export async function reorderPolicies(tenantId: string, order: readonly string[]): Promise<Reordered> {
  return db().transaction(async (tx) => {
    await tx.execute(sql.raw(`SET CONSTRAINTS "${PRIORITY_CONSTRAINT}" DEFERRED`))
    const locked = await tx
      .select({ id: policyTable.id, name: policyTable.name, type: policyTable.type, priority: policyTable.priority })
      .from(policyTable)
      .where(eq(policyTable.tenantId, tenantId))
      .for("update")
    const current = precedenceOrder(locked)
    if (!sameMembers(current.map((row) => row.id), order)) throw staleOrder()
    const moved = assignPriorities(current, order)
    for (const change of moved) {
      await tx
        .update(policyTable)
        .set({ priority: change.to })
        .where(and(eq(policyTable.id, change.id), eq(policyTable.tenantId, tenantId)))
    }
    return { before: current.map((row) => row.id), after: [...order], moved }
  })
}
