import { logger } from "./server-logger"
import { createMcpDiscoveryScheduleStore } from "./mcp-discovery-schedule-store"
import {
  consoleCanDiscoverMcpServer,
  mcpDiscoveryRequeueReason,
  type McpDiscoveryRequeueReason,
  type McpDiscoveryRequeueState,
} from "./mcp-discovery-requeue"
import type { McpDiscoveryScheduleStore } from "./mcp-discovery-scheduler"

export interface McpDiscoveryQueueRequest {
  readonly tenantId: string
  readonly mcpServerId: string
  readonly before: McpDiscoveryRequeueState | null
  readonly after: McpDiscoveryRequeueState
  readonly credentialTouched: boolean
  readonly store?: McpDiscoveryScheduleStore
  readonly now?: () => Date
}

export async function queueMcpDiscoveryForSave(
  request: McpDiscoveryQueueRequest,
): Promise<McpDiscoveryRequeueReason | null> {
  try {
    if (!consoleCanDiscoverMcpServer(request.after)) return null

    const store = request.store ?? createMcpDiscoveryScheduleStore()
    const hasSyncedCatalogue =
      request.before === null
        ? false
        : await store.hasSyncedCatalogue({ tenantId: request.tenantId, mcpServerId: request.mcpServerId })

    const reason = mcpDiscoveryRequeueReason({
      before: request.before,
      after: request.after,
      credentialTouched: request.credentialTouched,
      hasSyncedCatalogue,
    })
    if (reason === null) return null

    await store.requeueServer({
      tenantId: request.tenantId,
      mcpServerId: request.mcpServerId,
      now: (request.now ?? (() => new Date()))(),
    })
    return reason
  } catch (error) {
    logger.error("mcp discovery queue write failed", {
      mcpServerId: request.mcpServerId,
      error: error,
    })
    return null
  }
}
