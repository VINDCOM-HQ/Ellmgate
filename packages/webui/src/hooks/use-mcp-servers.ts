import { createResource, createEffect, onCleanup } from "solid-js"
import type { EnterpriseConfigContextValue } from "@/context/enterprise-config"
import { createAuthenticatedFetch } from "@/utils/authenticated-fetch"
import { loadMcpInventoryForComposer, type McpServerListItem } from "@/api/fetch-mcp-servers"
import { getGatewayUrl } from "@/config/gateway-url"

export function useMcpServers(enterprise: EnterpriseConfigContextValue | undefined) {
  const [resource, { refetch }] = createResource(
    () => (enterprise ? { enterprise } : null),
    async (src): Promise<McpServerListItem[]> => {
      if (!src) return []
      const loaded = await loadMcpInventoryForComposer(getGatewayUrl(), createAuthenticatedFetch(src.enterprise))
      return loaded.servers
    },
  )

  createEffect(() => {
    if (!enterprise) return
    if (typeof document === "undefined") return
    const handler = () => {
      if (document.visibilityState !== "visible") return
      void refetch()
    }
    document.addEventListener("visibilitychange", handler)
    onCleanup(() => document.removeEventListener("visibilitychange", handler))
  })

  return { resource, refetch }
}
