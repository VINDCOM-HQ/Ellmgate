import { z } from "zod"
import { requireRole } from "#lib/server/auth.ts"
import { NO_STORE_HEADERS, handleError, parseBody } from "#lib/server/api-utils.ts"
import { withTenantDbTransaction } from "#db"
import { recordConsoleChangeAtomically } from "#lib/server/console-change.ts"
import { ConfigPublisher } from "#lib/server/config-publisher.ts"
import { reorderPolicies } from "#lib/server/policy-priority.ts"
import type { RequestHandler } from "./$types"

const PolicyOrder = z.strictObject({
  policyIds: z
    .array(z.string().uuid())
    .min(1)
    .max(1000)
    .refine((ids) => new Set(ids).size === ids.length, "A policy can appear in the order once"),
})

export const PUT: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_security")
    const body = await parseBody(request, PolicyOrder)
    const result = await withTenantDbTransaction(auth.tenantId, async () => {
      const reordered = await reorderPolicies(auth.tenantId, body.policyIds)
      if (reordered.moved.length > 0) {
        await recordConsoleChangeAtomically(auth, request, 200, {
          resource: "policies",
          resourceKey: "order",
          action: "policy.reordered",
          before: { order: reordered.before },
          after: { order: reordered.after },
          fields: ["order"],
          details: {
            moved: reordered.moved.map((change) => ({ policyId: change.id, from: change.from, to: change.to })),
          },
        })
      }
      return reordered
    })
    if (result.moved.length > 0) ConfigPublisher.publishConfigChanged(auth.tenantId, "policies")
    return Response.json({ data: { order: result.after, moved: result.moved } }, { headers: NO_STORE_HEADERS })
  } catch (e) {
    return handleError(e)
  }
}
