import { z } from "zod"
import { eq, and } from "drizzle-orm"
import { db } from "#db"
import { agentRegistrationTable } from "#schema"
import { findAgentCallerUser } from "#lib/server/agent-caller.ts"
import { requireDeviceAuth } from "#lib/server/device-route-auth.ts"
import { auditLog } from "#lib/server/audit.ts"
import { handleError, apiErrorResponse, parseInput } from "#lib/server/api-utils.ts"
import type { RequestHandler } from "./$types"

const RegistrationParams = z.strictObject({
  hostname: z
    .string()
    .min(1)
    .max(255)
    .regex(/^[^\u0000-\u001f\u007f]+$/),
})

function notFound(): Response {
  return apiErrorResponse({ status: 404, message: "Agent registration not found" })
}

export const DELETE: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireDeviceAuth(request)
    const { hostname } = parseInput(RegistrationParams, { hostname: params.hostname })

    const user = await findAgentCallerUser(auth.tenantId, auth.userId, auth.subjectSpace)
    if (!user) return notFound()

    const [updated] = await db()
      .update(agentRegistrationTable)
      .set({ lastHeartbeatAt: null })
      .where(
        and(
          eq(agentRegistrationTable.tenantId, auth.tenantId),
          eq(agentRegistrationTable.userId, user.id),
          eq(agentRegistrationTable.hostname, hostname),
        ),
      )
      .returning({ id: agentRegistrationTable.id })

    if (!updated) return notFound()

    await auditLog(auth, request, 204)
    return new Response(null, { status: 204 })
  } catch (e) {
    return handleError(e)
  }
}
