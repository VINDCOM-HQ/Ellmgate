import { z } from "zod"
import type { ConsoleChangeHistory } from "@vindcom/platform-core/enterprise-contracts/console-change-history"
import type { ConsoleChangeRestore } from "@vindcom/platform-core/enterprise-contracts/console-change-restore"
import { AUDIT_TRAIL_VIEW_PERMISSIONS } from "#lib/access-permissions.ts"
import { auditLog } from "#lib/server/audit.ts"
import type { AuthContext } from "#lib/server/auth.ts"
import { restoreTarget } from "#lib/server/console-change-restore-targets.ts"
import { requireAnyPermission } from "#lib/server/department-auth.ts"
import { createConsoleChangeHost } from "#lib/server/enterprise/hosts/console-change-host.ts"
import { createConsoleChangeRestoreHost } from "#lib/server/enterprise/hosts/console-change-restore-host.ts"
import { loadConsoleChangeHistory } from "#lib/server/enterprise/loaders/console-change-history.ts"
import { loadConsoleChangeRestore } from "#lib/server/enterprise/loaders/console-change-restore.ts"
import { requireLicenseFeature } from "#lib/server/license-features.ts"

export const NO_STORE = { "Cache-Control": "no-store" }

export const ChangeId = z.string().uuid()

export const HistoryQuery = z
  .object({
    resource: z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/),
    resourceKey: z.string().max(256).regex(/^[^\u0000-\u001f]*$/).default(""),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict()

export const RestoreBody = z
  .object({
    confirm: z.literal(true),
    expectedHeadId: z.string().uuid(),
  })
  .strict()

export type HistoryAccess = {
  readonly auth: AuthContext
  readonly history: ConsoleChangeHistory.Module
  readonly host: ConsoleChangeHistory.Host
  readonly restore: ConsoleChangeRestore.Module
}

export async function requireHistoryAccess(request: Request): Promise<HistoryAccess> {
  const auth = await requireAnyPermission(request, AUDIT_TRAIL_VIEW_PERMISSIONS)
  await requireLicenseFeature(auth.tenantId, "auditTrail")
  const history = await loadConsoleChangeHistory()
  const restore = await loadConsoleChangeRestore()
  return { auth, history, host: createConsoleChangeHost(), restore }
}

export type VersionView = ConsoleChangeHistory.Version & ConsoleChangeRestore.VersionStatus

export function versionView(access: HistoryAccess, version: ConsoleChangeHistory.Version): VersionView {
  return { ...version, ...access.restore.versionStatus(version, restoreTarget(version.resource)) }
}

export function restoreSupported(resource: string): boolean {
  return restoreTarget(resource) !== null
}

export async function recordHistoryRead(
  access: HistoryAccess,
  request: Request,
  details: Record<string, unknown>,
): Promise<void> {
  await auditLog(access.auth, request, 200, {
    forceLog: true,
    resource: "console_change_history",
    action: "read",
    details,
  })
}

export type Restored = ConsoleChangeRestore.Restored

export async function restoreVersion(
  access: HistoryAccess,
  request: Request,
  auditId: string,
  body: z.infer<typeof RestoreBody>,
): Promise<Restored> {
  return access.restore.restoreVersion(createConsoleChangeRestoreHost(access.host), {
    tenantId: access.auth.tenantId,
    request,
    auditId,
    expectedHeadId: body.expectedHeadId,
  })
}
