import { createResource, createEffect, onCleanup } from "solid-js"
import type { EnterpriseConfigContextValue } from "@/context/enterprise-config"
import { createAuthenticatedFetch } from "@/utils/authenticated-fetch"
import { fetchDeclarativePlugins, type DeclarativePluginListItem } from "@/api/fetch-declarative-plugins"
import { getGatewayUrl } from "@/config/gateway-url"

export function useDeclarativePlugins(enterprise: EnterpriseConfigContextValue | undefined) {
  const [resource, { refetch }] = createResource(
    () => (enterprise ? { enterprise } : null),
    async (src): Promise<DeclarativePluginListItem[]> => {
      if (!src) return []
      const fetchImpl = createAuthenticatedFetch(src.enterprise)
      return fetchDeclarativePlugins(getGatewayUrl(), fetchImpl)
    },
  )

  createEffect(() => {
    if (!enterprise) return
    if (typeof document === "undefined") return
    const handler = () => {
      if (document.visibilityState === "visible") void refetch()
    }
    document.addEventListener("visibilitychange", handler)
    onCleanup(() => document.removeEventListener("visibilitychange", handler))
  })

  return { resource, refetch }
}
