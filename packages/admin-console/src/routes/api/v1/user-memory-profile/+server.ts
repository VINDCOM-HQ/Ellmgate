import { userMemoryOwnerId } from "#lib/server/user-memory-owner.ts"
import { requireAuth } from "#lib/server/auth.ts"
import { parseBody, handleError, ApiError } from "#lib/server/api-utils.ts"
import { MemoryService } from "#lib/server/memory-service.ts"
import { UserMemory } from "@vindcom/platform-core/schemas/user-memory"
import { auditLog } from "#lib/server/audit.ts"
import { auditDiff } from "#lib/server/audit-details.ts"
import type { RequestHandler } from "./$types"

const PROFILE_AUDIT_KEYS = ["expertiseLevel", "preferredResponseStyle", "domainKeywordCount"]

function profileAuditShape(profile: UserMemory.BehaviourProfile | null): Record<string, unknown> | null {
  if (!profile) return null
  return {
    expertiseLevel: profile.expertiseLevel,
    preferredResponseStyle: profile.preferredResponseStyle,
    domainKeywordCount: profile.domainKeywords.length,
  }
}

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireAuth(request)

    const ownerId = await userMemoryOwnerId(auth)
    if (!ownerId) return Response.json({ data: null })

    const profile = await MemoryService.getProfile(auth.tenantId, ownerId)
    return Response.json({ data: profile })
  } catch (error) {
    return handleError(error)
  }
}

export const PATCH: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireAuth(request)
    const body = await parseBody(request, UserMemory.ProfileUpdate)

    const ownerId = await userMemoryOwnerId(auth)
    if (!ownerId) throw new ApiError(404, "User not provisioned")

    const before = await MemoryService.getProfile(auth.tenantId, ownerId)
    const profile = await MemoryService.upsertProfile(auth.tenantId, ownerId, body)
    await auditLog(auth, request, 200, {
      resource: "user_behaviour_profile",
      resourceId: profile.id,
      action: "profile.update",
      details: auditDiff(profileAuditShape(before), profileAuditShape(profile), PROFILE_AUDIT_KEYS),
    })
    return Response.json({ data: profile })
  } catch (error) {
    return handleError(error)
  }
}
