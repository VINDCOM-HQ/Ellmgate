import { createResource, createEffect, onCleanup } from "solid-js"
import type { EnterpriseConfigContextValue } from "@/context/enterprise-config"
import { createAuthenticatedFetch } from "@/utils/authenticated-fetch"
import { fetchManagedSkills } from "@/api/fetch-managed-skills"
import { getGatewayUrl } from "@/config/gateway-url"
import type { ManagedSkillListItem } from "@/utils/composer-prompt-extras"

export function useManagedSkills(enterprise: EnterpriseConfigContextValue | undefined) {
  const [resource, { refetch }] = createResource(
    () => (enterprise ? { enterprise } : null),
    async (src): Promise<ManagedSkillListItem[]> => {
      if (!src) return []
      const fetchImpl = createAuthenticatedFetch(src.enterprise)
      return fetchManagedSkills(getGatewayUrl(), fetchImpl)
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
