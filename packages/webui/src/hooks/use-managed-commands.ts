import { createResource, createEffect, onCleanup } from "solid-js"
import type { EnterpriseConfigContextValue } from "@/context/enterprise-config"
import { createAuthenticatedFetch } from "@/utils/authenticated-fetch"
import { fetchManagedCommands, type ManagedCommandRow } from "@/api/fetch-managed-commands"
import { getGatewayUrl } from "@/config/gateway-url"

export function useManagedCommands(enterprise: EnterpriseConfigContextValue | undefined) {
  const [resource, { refetch }] = createResource(
    () => (enterprise ? { enterprise } : null),
    async (src): Promise<ManagedCommandRow[]> => {
      if (!src) return []
      const fetchImpl = createAuthenticatedFetch(src.enterprise)
      return fetchManagedCommands(getGatewayUrl(), fetchImpl)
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
