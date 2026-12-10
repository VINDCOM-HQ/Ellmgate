import { z } from "zod"
import { eq, and } from "drizzle-orm"
import { db } from "#db"
import { managedSkillTable } from "#schema"
import { requireAuth, requireRole } from "#lib/server/auth.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { parseBody, parseInput, handleError, apiErrorResponse } from "#lib/server/api-utils.ts"
import { ConfigPublisher } from "#lib/server/config-publisher.ts"
import { isUniqueViolation, skillNameConflictResponse, skillNameTaken } from "#lib/server/skill-name-conflict.ts"
import { SkillInput } from "#lib/server/skill-input.ts"
import type { RequestHandler } from "./$types"

const SkillId = z.string().uuid()

export const GET: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireAuth(request)
    const skillId = parseInput(SkillId, params.id)
    const [skill] = await db()
      .select()
      .from(managedSkillTable)
      .where(and(eq(managedSkillTable.id, skillId), eq(managedSkillTable.tenantId, auth.tenantId)))
      .limit(1)

    if (!skill) {
      return apiErrorResponse({ status: 404, message: "Skill not found" })
    }
    return Response.json({ data: skill })
  } catch (e) {
    return handleError(e)
  }
}

export const PATCH: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    const skillId = parseInput(SkillId, params.id)
    const body = await parseBody(request, SkillInput.Update)
    if (body.name !== undefined && (await skillNameTaken(auth.tenantId, body.name, skillId))) {
      return skillNameConflictResponse()
    }

    const [previous] = await db()
      .select()
      .from(managedSkillTable)
      .where(and(eq(managedSkillTable.id, skillId), eq(managedSkillTable.tenantId, auth.tenantId)))
      .limit(1)

    const [updated] = await db()
      .update(managedSkillTable)
      .set(body)
      .where(and(eq(managedSkillTable.id, skillId), eq(managedSkillTable.tenantId, auth.tenantId)))
      .returning()

    if (!updated) {
      return apiErrorResponse({ status: 404, message: "Skill not found" })
    }

    await recordConsoleChange(auth, request, 200, { resourceId: updated.id, before: previous ?? null, after: updated })
    ConfigPublisher.publishConfigChanged(auth.tenantId, "skills")
    return Response.json({ data: updated })
  } catch (e) {
    if (isUniqueViolation(e)) return skillNameConflictResponse()
    return handleError(e)
  }
}

export const DELETE: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    const skillId = parseInput(SkillId, params.id)

    const [deleted] = await db()
      .delete(managedSkillTable)
      .where(and(eq(managedSkillTable.id, skillId), eq(managedSkillTable.tenantId, auth.tenantId)))
      .returning()

    if (!deleted) {
      return apiErrorResponse({ status: 404, message: "Skill not found" })
    }

    await recordConsoleChange(auth, request, 204, { resourceId: deleted.id, before: deleted, after: null })
    ConfigPublisher.publishConfigChanged(auth.tenantId, "skills")
    return new Response(null, { status: 204 })
  } catch (e) {
    return handleError(e)
  }
}
