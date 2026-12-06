import { z } from "zod"
import { requireAuth, requireRole, validateCsrf } from "#lib/server/auth.ts"
import { handleError, parseBody } from "#lib/server/api-utils.ts"
import { ConfigPublisher } from "#lib/server/config-publisher.ts"
import { WebSearchPolicy } from "@vindcom/platform-core/schemas/web-search-policy"
import { auditLog } from "#lib/server/audit.ts"
import { auditDiff } from "#lib/server/audit-details.ts"
import { requireIfMatch } from "#lib/server/conditional-request.ts"
import {
  readWebSearchPolicy,
  saveWebSearchPolicy,
  type VersionedWebSearchPolicy,
} from "#lib/server/web-search-policy-store.ts"
import type { RequestHandler } from "./$types"

const WEB_SEARCH_AUDIT_KEYS = [
  "mode",
  "blockedDomains",
  "blockedCategories",
  "allowedDomains",
  "enabled",
  "enforcement",
  "recordSearchTerms",
  "allowLocalServices",
]

const RETIRED_SEARCH_INDEX_FIELDS = ["searchBackend", "searxngUrl"] as const

const SEARCH_INDEX_IS_OPERATOR_MANAGED =
  "The search index is run by the deployment operator and cannot be chosen in the admin console"

const PolicyUpdateRequest = z
  .unknown()
  .superRefine((body, ctx) => {
    if (!body || typeof body !== "object" || Array.isArray(body)) return
    RETIRED_SEARCH_INDEX_FIELDS.filter((field) => field in body).forEach((field) =>
      ctx.addIssue({ code: "custom", message: SEARCH_INDEX_IS_OPERATOR_MANAGED, path: [field] }),
    )
  })
  .pipe(WebSearchPolicy.Update.strict())

function policyResponse(policy: VersionedWebSearchPolicy): Response {
  return Response.json({ data: policy.view }, { headers: { "Cache-Control": "no-store", ETag: policy.etag } })
}

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireAuth(request)
    return policyResponse(await readWebSearchPolicy(auth.tenantId))
  } catch (e) {
    return handleError(e)
  }
}

export const PATCH: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    if (auth.session) validateCsrf(request, auth.session)
    const precondition = requireIfMatch(request)
    const parsed = await parseBody(request, PolicyUpdateRequest)
    const saved = await saveWebSearchPolicy(auth.tenantId, precondition, parsed)
    await auditLog(auth, request, 200, {
      resource: "web_search_policy",
      resourceId: saved.rowId,
      action: "web_search_policy.update",
      details: auditDiff(saved.previous, saved.view, WEB_SEARCH_AUDIT_KEYS),
    })
    ConfigPublisher.publishConfigChanged(auth.tenantId, "web-search")
    return policyResponse(saved)
  } catch (e) {
    return handleError(e)
  }
}
