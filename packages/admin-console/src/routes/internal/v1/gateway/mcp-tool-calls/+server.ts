import { McpToolCallCapture } from "@vindcom/platform-core/schemas/mcp-tool-call-capture"
import { requireGatewayService } from "#lib/server/gateway-auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { gatewayDeploymentTenantId } from "#lib/server/gateway-tenant.ts"
import { withNoStore } from "#lib/server/gateway-tenant-directory.ts"
import { recordMcpToolCalls } from "#lib/server/mcp-tool-call-captures.ts"
import { reportIngestNotRecorded } from "#lib/server/internal-ingest-loss.ts"
import { answerInternalIngest, readInternalIngest } from "#lib/server/internal-ingest.ts"
import type { RequestHandler } from "./$types"

export const POST: RequestHandler = async ({ request }) => {
  try {
    requireGatewayService(request)

    const ingest = await readInternalIngest(request, McpToolCallCapture.Batch, McpToolCallCapture.INGEST_MAX_BYTES)
    const tenantId = await gatewayDeploymentTenantId()
    return await answerInternalIngest("gateway.mcpToolCalls", ingest, async (batch) => ({
      accepted: await recordMcpToolCalls(tenantId, batch.calls),
    }))
  } catch (e) {
    reportIngestNotRecorded("mcp tool calls not recorded", "gateway.mcpToolCalls", e)
    return withNoStore(handleError(e))
  }
}
