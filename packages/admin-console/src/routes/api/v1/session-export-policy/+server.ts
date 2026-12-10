import { and, eq, inArray } from "drizzle-orm"
import { db } from "#db"
import { roleTable } from "#schema"
import { SessionExport } from "@vindcom/platform-core/schemas/session-export"
import { requireAuth, requireRole } from "#lib/server/auth.ts"
import { ConfigPublisher } from "#lib/server/config-publisher.ts"
import { resolveExportActor } from "#lib/server/session-export/access.ts"
import { actorFromAuth, auditExport } from "#lib/server/session-export/audit.ts"
import { enforceCsrf, errorResponse, ok } from "#lib/server/session-export/http.ts"
import { readJsonBody } from "#lib/server/session-export/json-body.ts"
import {
  applyEditionLimits,
  assertPolicyAllowedForEdition,
  loadStoredPolicy,
  resolveEdition,
  saveSessionExportPolicy,
} from "#lib/server/session-export/policy.ts"
import type { RequestHandler } from "./$types"
import { issuesValidationError, validationError } from "@vindcom/platform-core/http/api-error"

async function assertSupportRolesExist(tenantId: string, roleIds: readonly string[]): Promise<void> {
  if (roleIds.length === 0) return
  const rows = await db()
    .select({ id: roleTable.id })
    .from(roleTable)
    .where(and(eq(roleTable.tenantId, tenantId), inArray(roleTable.id, [...roleIds])))
  if (rows.length !== new Set(roleIds).size) throw validationError("supportRoleIds", "Contains an unknown role")
}

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireAuth(request)
    const [stored, edition, actor] = await Promise.all([
      loadStoredPolicy(auth.tenantId),
      resolveEdition(auth.tenantId),
      resolveExportActor(auth),
    ])
    return ok({
      policy: applyEditionLimits(stored.policy, edition),
      configured: stored.configured,
      updatedAt: stored.updatedAt,
      viewer: { isAdmin: actor.isAdmin, enterprise: edition.enterprise, dataProtection: edition.dataProtection },
    })
  } catch (e) {
    return errorResponse(e)
  }
}

export const PATCH: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_platform")
    enforceCsrf(auth, request)
    const body = await readJsonBody(request)
    const parsed = SessionExport.Policy.safeParse(body)
    if (!parsed.success) throw issuesValidationError(parsed.error)
    const edition = await resolveEdition(auth.tenantId)
    assertPolicyAllowedForEdition(parsed.data, edition)
    await assertSupportRolesExist(auth.tenantId, parsed.data.supportRoleIds)
    const actor = await resolveExportActor(auth)
    const change = await saveSessionExportPolicy(auth.tenantId, parsed.data, actor.userId)
    await auditExport({
      actor: actorFromAuth(auth, actor.userId),
      request,
      action: "policy_update",
      status: 200,
      details: {
        changed: Object.keys(change.after.policy).filter(
          (key) =>
            JSON.stringify(change.before[key as keyof SessionExport.Policy]) !==
            JSON.stringify(change.after.policy[key as keyof SessionExport.Policy]),
        ),
      },
    })
    void ConfigPublisher.publishConfigChanged(auth.tenantId, "session-exports")
    return ok({ policy: change.after.policy, configured: true, updatedAt: change.after.updatedAt })
  } catch (e) {
    return errorResponse(e)
  }
}
