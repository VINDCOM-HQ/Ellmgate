import { z } from "zod"
import type { SessionExportApi } from "@vindcom/platform-core/schemas/session-export-api"
import { requireAuth } from "#lib/server/auth.ts"
import { buildContext, errorResponse, ok, record } from "#lib/server/session-export/http.ts"
import { listAudienceCandidates } from "#lib/server/session-export/grants.ts"
import type { RequestHandler } from "./$types"
import { validationError } from "@vindcom/platform-core/http/api-error"

const Query = z
  .string()
  .max(100)
  .regex(/^[^\u0000-\u001f\u007f]*$/)
  .default("")

export const GET: RequestHandler = async ({ request, url }) => {
  try {
    const auth = await requireAuth(request)
    const parsed = Query.safeParse(url.searchParams.get("query") ?? undefined)
    if (!parsed.success) throw validationError("query", "Must be at most 100 printable characters")
    const ctx = await buildContext(auth, request)
    const candidates = await listAudienceCandidates({
      tenantId: auth.tenantId,
      query: parsed.data.trim(),
      policy: ctx.policy,
      excludeUserId: ctx.actor.userId,
    })
    await record(ctx, "audience_candidates", 200, undefined, {
      count: candidates.users.length + candidates.roles.length + candidates.departments.length,
    })
    const reply: SessionExportApi.AudienceCandidates = { ...candidates, audience: ctx.policy.audience }
    return ok(reply)
  } catch (e) {
    return errorResponse(e)
  }
}
