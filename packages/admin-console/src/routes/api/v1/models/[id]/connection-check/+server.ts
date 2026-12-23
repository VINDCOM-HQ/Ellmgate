import { and, eq } from "drizzle-orm"
import { z } from "zod"
import { db } from "#db"
import { llmConfigTable } from "#schema"
import { ConsoleCalleeApi } from "@vindcom/platform-core/internal-api/console-callee"
import { ConsoleGatewayContract } from "@vindcom/platform-core/internal-api/console-gateway"
import { InternalRoute } from "@vindcom/platform-core/internal-api/route"
import { requireRole } from "#lib/server/auth.ts"
import { apiErrorResponse, handleError, parseInput } from "#lib/server/api-utils.ts"
import { gatewayServiceTarget } from "#lib/server/gateway-auth.ts"
import { assertDeploymentTenant } from "#lib/server/gateway-tenant.ts"
import { houseHeaders } from "#lib/server/request-correlation.ts"
import type { RequestHandler } from "./$types"

const ModelId = z.string().uuid()

function statusResponse(status: "reachable" | "unavailable"): Response {
  return Response.json({ data: { status } }, { headers: { "Cache-Control": "no-store" } })
}

export const POST: RequestHandler = async ({ request, params }) => {
  try {
    const auth = await requireRole(request, "manage_ai")
    await assertDeploymentTenant(auth.tenantId)
    const id = parseInput(ModelId, params.id)
    const [model] = await db()
      .select({ modelId: llmConfigTable.modelId })
      .from(llmConfigTable)
      .where(and(
        eq(llmConfigTable.id, id),
        eq(llmConfigTable.tenantId, auth.tenantId),
        eq(llmConfigTable.providerId, "ollama"),
        eq(llmConfigTable.enabled, true),
      ))
      .limit(1)
    if (!model) return apiErrorResponse({ status: 404, message: "Enabled Ollama model not found" })

    const target = gatewayServiceTarget()
    if (target.status !== "configured") return statusResponse("unavailable")
    const route = ConsoleGatewayContract.route("console.ollama.connectionCheck")
    try {
      const response = await fetch(InternalRoute.urlFor(target.baseUrl, route), {
        method: "POST",
        headers: { ...houseHeaders(), "Content-Type": "application/json", Authorization: target.authorization },
        body: JSON.stringify({ modelId: model.modelId }),
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      })
      if (!response.ok) return statusResponse("unavailable")
      const checked = ConsoleCalleeApi.OllamaConnectionCheckResponse.safeParse(await response.json())
      return statusResponse(checked.success ? checked.data.data.status : "unavailable")
    } catch {
      return statusResponse("unavailable")
    }
  } catch (error) {
    return handleError(error)
  }
}
