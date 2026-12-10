import { sql } from "drizzle-orm"
import type { ConsoleChangeHistory } from "@vindcom/platform-core/enterprise-contracts/console-change-history"
import type { ConsoleChangeRestore } from "@vindcom/platform-core/enterprise-contracts/console-change-restore"
import { db, withTenantDbTransaction } from "#db"
import { CONSOLE_CHANGE_RESTORE_PERMISSIONS } from "#lib/access-permissions.ts"
import { isUuid } from "#lib/server/audit-target.ts"
import { requireRole, type AuthContext } from "#lib/server/auth.ts"
import { recordConsoleChangeAtomically } from "#lib/server/console-change.ts"
import { restoreTarget } from "#lib/server/console-change-restore-targets.ts"

async function advisoryXactLock(key: string): Promise<void> {
  await db().execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`)
}

async function requireRestorePermission(request: Request): Promise<void> {
  await requireRole(request, CONSOLE_CHANGE_RESTORE_PERMISSIONS)
}

async function recordRestore(
  actor: AuthContext,
  request: Request,
  change: ConsoleChangeRestore.RecordedRestore,
): Promise<void> {
  await recordConsoleChangeAtomically(actor, request, 200, {
    ...change,
    ...(isUuid(change.resourceKey) ? { resourceId: change.resourceKey } : {}),
  })
}

export function createConsoleChangeRestoreHost(
  history: ConsoleChangeHistory.Host,
): ConsoleChangeRestore.Host<AuthContext> {
  return {
    history,
    restoreTarget,
    requireRestorePermission,
    withTenantTransaction: (tenantId, run) => withTenantDbTransaction(tenantId, () => run()),
    advisoryXactLock,
    recordRestore,
  }
}
