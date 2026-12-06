import { eq } from "drizzle-orm"
import { db } from "#db"
import { advisorConfigTable } from "#schema"
import { requireRole } from "#lib/server/auth.ts"
import { handleError, parseBody, isTableMissing, safeTableFallback, apiErrorResponse } from "#lib/server/api-utils.ts"
import { ConfigPublisher } from "#lib/server/config-publisher.ts"
import { AdvisorConfig } from "@vindcom/platform-core/schemas/advisor-config"
import { requireLicenseFeature } from "#lib/server/license-features.ts"
import { auditLog } from "#lib/server/audit.ts"
import { auditDiff } from "#lib/server/audit-details.ts"
import type { RequestHandler } from "./$types"

type AdvisorRow = typeof advisorConfigTable.$inferSelect

const ADVISOR_AUDIT_KEYS = [
  "enabled",
  "sensitivity",
  "checkCategories",
  "safeCommandCategories",
  "model",
  "maxTokens",
  "highRiskTools",
]

function toResponseShape(row: AdvisorRow) {
  return {
    enabled: row.enabled,
    sensitivity: row.sensitivity,
    checkCategories: row.checkCategories,
    safeCommandCategories: row.safeCommandCategories,
    model: row.model,
    maxTokens: row.maxTokens,
    highRiskTools: AdvisorConfig.parseStoredHighRiskTools(row.highRiskTools),
  }
}

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, ["manage_security", "view_configuration"])
    await requireLicenseFeature(auth.tenantId, "advisor")
    const rows = await db()
      .select()
      .from(advisorConfigTable)
      .where(eq(advisorConfigTable.tenantId, auth.tenantId))
      .limit(1)
      .catch(safeTableFallback([]))

    const row = rows[0]
    return Response.json({ data: row ? toResponseShape(row) : AdvisorConfig.DEFAULTS })
  } catch (e) {
    return handleError(e)
  }
}

export const PATCH: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_security")
    await requireLicenseFeature(auth.tenantId, "advisor")
    const tenantId = auth.tenantId
    const parsed = await parseBody(request, AdvisorConfig.Update.strict())

    const insertDefaults = {
      tenantId,
      enabled: parsed.enabled ?? AdvisorConfig.DEFAULTS.enabled,
      sensitivity: parsed.sensitivity ?? AdvisorConfig.DEFAULTS.sensitivity,
      checkCategories: parsed.checkCategories ?? AdvisorConfig.DEFAULTS.checkCategories,
      safeCommandCategories: parsed.safeCommandCategories ?? AdvisorConfig.DEFAULTS.safeCommandCategories,
      model: parsed.model ?? AdvisorConfig.DEFAULTS.model,
      maxTokens: parsed.maxTokens ?? AdvisorConfig.DEFAULTS.maxTokens,
      highRiskTools: parsed.highRiskTools ?? AdvisorConfig.DEFAULTS.highRiskTools,
    }

    const saved = await db().transaction(async (tx) => {
      const existing = await tx
        .select()
        .from(advisorConfigTable)
        .where(eq(advisorConfigTable.tenantId, tenantId))
        .limit(1)
        .for("update")

      const updateSet: Partial<typeof advisorConfigTable.$inferInsert> = {}
      if (parsed.enabled !== undefined) updateSet.enabled = parsed.enabled
      if (parsed.sensitivity !== undefined) updateSet.sensitivity = parsed.sensitivity
      if (parsed.checkCategories !== undefined) updateSet.checkCategories = parsed.checkCategories
      if (parsed.safeCommandCategories !== undefined) updateSet.safeCommandCategories = parsed.safeCommandCategories
      if (parsed.model !== undefined) updateSet.model = parsed.model
      if (parsed.maxTokens !== undefined) updateSet.maxTokens = parsed.maxTokens
      if (parsed.highRiskTools !== undefined) updateSet.highRiskTools = parsed.highRiskTools

      const mergedSet = existing[0] ? updateSet : insertDefaults

      await tx.insert(advisorConfigTable).values(insertDefaults).onConflictDoUpdate({
        target: advisorConfigTable.tenantId,
        set: mergedSet,
      })

      const rows = await tx.select().from(advisorConfigTable).where(eq(advisorConfigTable.tenantId, tenantId)).limit(1)

      return { before: existing[0], after: rows[0] }
    })

    const row = saved.after
    if (!row) {
      return apiErrorResponse({ status: 500, message: "Configuration not found after save" })
    }

    await auditLog(auth, request, 200, {
      resource: "advisor_config",
      action: "advisor_config.update",
      details: auditDiff(saved.before ? toResponseShape(saved.before) : null, toResponseShape(row), ADVISOR_AUDIT_KEYS),
    })

    ConfigPublisher.publishConfigChanged(auth.tenantId, "advisor")
    return Response.json({ data: toResponseShape(row) })
  } catch (e) {
    if (isTableMissing(e)) {
      return apiErrorResponse({
        status: 503,
        message: "Advisor configuration is not available. Database migration required.",
      })
    }
    return handleError(e)
  }
}
