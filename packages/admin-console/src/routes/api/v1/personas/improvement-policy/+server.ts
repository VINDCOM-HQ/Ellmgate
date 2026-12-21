import { z } from "zod"
import { requireRole } from "#lib/server/auth.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { handleError, parseBody } from "#lib/server/api-utils.ts"
import { ConfigPublisher } from "#lib/server/config-publisher.ts"
import { ImprovementTargetingStore } from "#lib/server/improvement-targeting-store.ts"
import { ImprovementTargeting } from "@vindcom/platform-core/schemas/improvement-targeting"
import type { RequestHandler } from "./$types"

const Body = z.strictObject({ improvementPolicy: ImprovementTargeting.Stored.nullable() })

export const GET: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, ["manage_ai", "view_configuration"])
    return Response.json({ data: await ImprovementTargetingStore.read(auth.tenantId) })
  } catch (e) {
    return handleError(e)
  }
}

export const PUT: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    const body = await parseBody(request, Body)
    await ImprovementTargetingStore.assertValid(auth.tenantId, body.improvementPolicy)
    const before = await ImprovementTargetingStore.read(auth.tenantId)
    const after = await ImprovementTargetingStore.write(auth.tenantId, body.improvementPolicy)
    await recordConsoleChange(auth, request, 200, {
      resource: "improvement-policy",
      resourceKey: auth.tenantId,
      before: ImprovementTargetingStore.recorded(before),
      after: ImprovementTargetingStore.recorded(after),
    })
    ConfigPublisher.publishConfigChanged(auth.tenantId, "tenant")
    return Response.json({ data: after })
  } catch (e) {
    return handleError(e)
  }
}
