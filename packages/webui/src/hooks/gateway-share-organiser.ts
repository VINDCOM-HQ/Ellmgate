import { createResource, type Accessor } from "solid-js"
import {
  GatewayRequestError,
  type CreateShareRequest,
  type GatewayClient,
  type GatewaySession,
  type ShareAccess,
  type ShareAudienceResponse,
  type ShareInfo,
  type SharePolicyView,
  type SharedView,
  type UpdateShareRequest,
} from "@/api/gateway-client"
import type { SessionBroadcast } from "@/utils/session-broadcast"
import { messageFromError } from "@/utils/gateway-error-message"

export type GatewayShareOrganiserOptions = {
  client: GatewayClient
  broadcast: SessionBroadcast
  rawSessions: Accessor<GatewaySession[]>
  refetchSessions: () => unknown
  setFlowError: (message: string | null) => void
}

const NOT_FOUND = 404

export function createGatewayShareOrganiser(options: GatewayShareOrganiserOptions) {
  const { client, broadcast, rawSessions, refetchSessions, setFlowError } = options

  const [policy, policyApi] = createResource<SharePolicyView | null, true>(
    () => true,
    async () => {
      try {
        return await client.getSharePolicy()
      } catch {
        return null
      }
    },
  )

  function sharingAllowed(): boolean {
    return policy.latest?.sharingAllowed === true
  }

  function downloadAllowed(): boolean {
    return policy.latest?.downloadAllowed === true
  }

  function ensureSharePolicy(): void {
    if (!policy.loading && policy.latest == null) void policyApi.refetch()
  }

  function refreshSharePolicy(): void {
    void policyApi.refetch()
  }

  function sessionShared(sessionId: string): boolean {
    return rawSessions().some((s) => s.id === sessionId && s.shared === true)
  }

  async function sharingChanged(): Promise<void> {
    await refetchSessions()
    broadcast.notify("session.list.changed")
  }

  async function shareSession(sessionId: string, request: CreateShareRequest): Promise<ShareInfo> {
    const info = await client.createShare(sessionId, request)
    await sharingChanged()
    return info
  }

  async function loadShareAudience(query: string): Promise<ShareAudienceResponse> {
    return client.getShareAudience(query)
  }

  async function whenShareEnded<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run()
    } catch (error) {
      if (error instanceof GatewayRequestError && error.status === NOT_FOUND) await sharingChanged()
      throw error
    }
  }

  async function loadShareAccess(sessionId: string): Promise<ShareAccess> {
    return whenShareEnded(() => client.getShareAccess(sessionId))
  }

  async function updateShareAccess(sessionId: string, request: UpdateShareRequest): Promise<ShareAccess> {
    return whenShareEnded(() => client.updateShareAccess(sessionId, request))
  }

  async function unshareSession(sessionId: string): Promise<boolean> {
    setFlowError(null)
    try {
      await client.revokeShare(sessionId)
      await sharingChanged()
      return true
    } catch (e) {
      setFlowError(messageFromError(e))
      return false
    }
  }

  async function loadShared(shareId: string): Promise<SharedView | null> {
    try {
      return await client.getShared(shareId)
    } catch (e) {
      setFlowError(messageFromError(e))
      return null
    }
  }

  return {
    sharingAllowed,
    downloadAllowed,
    ensureSharePolicy,
    refreshSharePolicy,
    sessionShared,
    shareSession,
    loadShareAudience,
    loadShareAccess,
    updateShareAccess,
    unshareSession,
    loadShared,
  }
}
