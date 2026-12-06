import { createMemo } from "solid-js"
import { useParams } from "@solidjs/router"
import { useWorkspaceStore } from "@/context/workspace/workspace-store"
import { tryDecodeBase64 } from "@/utils/safe-base64"

export const FEATURED_PROVIDER_IDS = ["anthropic", "openai", "google", "openrouter", "vercel"]

export function useProviderCatalog() {
  const workspaces = useWorkspaceStore()
  const route = useParams()

  const listing = createMemo(() => {
    const folder = tryDecodeBase64(route.dir)
    return folder ? workspaces.child(folder)[0].provider : workspaces.data.provider
  })
  return { all: listing }
}
