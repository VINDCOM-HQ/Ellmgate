import { z } from "zod"
import { eq } from "drizzle-orm"
import { db } from "#db"
import { managedSkillTable } from "#schema"
import { requireAuth, requireRole } from "#lib/server/auth.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { createdResponse, handleError, parseBody } from "#lib/server/api-utils.ts"
import { ConfigPublisher } from "#lib/server/config-publisher.ts"
import { isUniqueViolation, skillNameConflictResponse, skillNameTaken } from "#lib/server/skill-name-conflict.ts"
import { ManagedSkill } from "@vindcom/platform-core/schemas/managed-skill"
import type { RequestHandler } from "./$types"
import { createdOnce } from "#lib/server/created-once.ts"

const createSkillSchema = z.strictObject({
  name: ManagedSkill.Name,
  description: z.string().min(1).max(512),
  content: z.string().min(1).max(102400),
  disabled: z.boolean().default(false),
})

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireAuth(request)
    const skills = await db().select().from(managedSkillTable).where(eq(managedSkillTable.tenantId, auth.tenantId))
    return Response.json({ data: skills })
  } catch (e) {
    return handleError(e)
  }
}

export const POST: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    const body = await parseBody(request, createSkillSchema)
    return await createdOnce("skills", request, auth, body, async () => {
      if (await skillNameTaken(auth.tenantId, body.name)) return skillNameConflictResponse()

      const [skill] = await db()
        .insert(managedSkillTable)
        .values({
          tenantId: auth.tenantId,
          name: body.name,
          description: body.description,
          content: body.content,
          disabled: body.disabled,
        })
        .returning()

      await recordConsoleChange(auth, request, 201, { resourceId: skill.id, before: null, after: skill })
      ConfigPublisher.publishConfigChanged(auth.tenantId, "skills")
      return createdResponse(request, skill.id, { data: skill })
    })
  } catch (e) {
    if (isUniqueViolation(e)) return skillNameConflictResponse()
    return handleError(e)
  }
}
