import { z } from "zod"
import { eq, and } from "drizzle-orm"
import { db } from "#db"
import { managedSkillTable } from "#schema"
import { requireAuth, requireRole } from "#lib/server/auth.ts"
import { auditLog } from "#lib/server/audit.ts"
import { parseBody, parseInput, handleError, apiErrorResponse } from "#lib/server/api-utils.ts"
import { ConfigPublisher } from "#lib/server/config-publisher.ts"
import { isUniqueViolation, skillNameConflictResponse, skillNameTaken } from "#lib/server/skill-name-conflict.ts"
import { ManagedSkill } from "@vindcom/platform-core/schemas/managed-skill"
import type { RequestHandler } from "./$types"

const updateSkillSchema = z
  .strictObject({
    name: ManagedSkill.Name,
    description: z.string().min(1).max(512),
    content: z.string().min(1).max(102400),
    disabled: z.boolean(),
  })
  .partial()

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
    const body = await parseBody(request, updateSkillSchema)
    if (body.name !== undefined && (await skillNameTaken(auth.tenantId, body.name, skillId))) {
      return skillNameConflictResponse()
    }

    const [updated] = await db()
      .update(managedSkillTable)
      .set(body)
      .where(and(eq(managedSkillTable.id, skillId), eq(managedSkillTable.tenantId, auth.tenantId)))
      .returning()

    if (!updated) {
      return apiErrorResponse({ status: 404, message: "Skill not found" })
    }

    await auditLog(auth, request, 200)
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

    await auditLog(auth, request, 204)
    ConfigPublisher.publishConfigChanged(auth.tenantId, "skills")
    return new Response(null, { status: 204 })
  } catch (e) {
    return handleError(e)
  }
}
